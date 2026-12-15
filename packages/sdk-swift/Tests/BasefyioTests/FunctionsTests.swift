import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import Basefyio

/// A URLProtocol for Functions tests: records requests, and can answer in one piece, in released chunks,
/// fail with a URLError, or never answer.
final class FnProtocol: URLProtocol {
    enum Mode {
        case reply(Int, [String: String], Data)
        case chunks(Int, [String: String], first: Data)   // first chunk now, the rest through `releaseRest`
        case fail(URLError.Code)
        case hang
    }
    nonisolated(unsafe) static var mode: Mode = .reply(200, [:], Data())
    nonisolated(unsafe) static var requests: [(request: URLRequest, body: Data)] = []
    nonisolated(unsafe) static var live: FnProtocol?
    nonisolated(unsafe) static var stopped = false

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let n = stream.read(&buffer, maxLength: buffer.count)
                if n <= 0 { break }
                body.append(buffer, count: n)
            }
            stream.close()
        }
        FnProtocol.requests.append((request, body))
        FnProtocol.live = self
        switch FnProtocol.mode {
        case .reply(let status, let headers, let data):
            send(status, headers)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        case .chunks(let status, let headers, let first):
            send(status, headers)
            client?.urlProtocol(self, didLoad: first)
        case .fail(let code):
            client?.urlProtocol(self, didFailWithError: URLError(code))
        case .hang:
            break
        }
    }

    private func send(_ status: Int, _ headers: [String: String]) {
        let r = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!
        client?.urlProtocol(self, didReceive: r, cacheStoragePolicy: .notAllowed)
    }

    /// One more piece of body, the body staying open.
    func deliver(_ data: Data) { client?.urlProtocol(self, didLoad: data) }

    /// The connection drops in the middle of the body.
    func failRest(_ code: URLError.Code) { client?.urlProtocol(self, didFailWithError: URLError(code)) }

    func releaseRest(_ data: Data) {
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() { FnProtocol.stopped = true }
}

private func fnClient(_ mode: FnProtocol.Mode, headers: [String: String] = [:]) throws -> BasefyioClient {
    FnProtocol.mode = mode
    FnProtocol.requests = []
    FnProtocol.stopped = false
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [FnProtocol.self]
    return try BasefyioClient(
        url: "https://example.test", key: "anon-key", projectId: nil, headers: headers,
        session: URLSession(configuration: config))
}

private func ok(_ text: String = "{}", type: String = "application/json") -> FnProtocol.Mode {
    .reply(200, ["Content-Type": type], Data(text.utf8))
}
private func sent() -> URLRequest { FnProtocol.requests.last!.request }
private func sentBody() -> Data { FnProtocol.requests.last!.body }

/// Runs `body` and cancels it after `seconds`, so a stream that stops delivering fails a test in seconds
/// instead of waiting for the 150 s default. The cancelled consumer throws a `.transport` cancellation error.
private func within<T: Sendable>(_ seconds: TimeInterval = 5, _ body: @escaping @Sendable () async throws -> T) async throws -> T {
    let work = Task { try await body() }
    let watchdog = Task {
        try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
        work.cancel()
    }
    defer { watchdog.cancel() }
    return try await withTaskCancellationHandler { try await work.value } onCancel: { work.cancel() }
}

private struct Greeting: Codable, Equatable, Sendable { var name: String; var n: Int? }
private struct Snake: Decodable { var userName: String }

final class FunctionsTests: XCTestCase {
    // MARK: URL, name, method

    func testUrlHasNoProjectIdAndKeepsSubPathAndEncodesQuery() async throws {
        let c = try fnClient(ok())
        _ = try await c.functions.invoke("hello/a b/c", query: ["q": "x&y=z+1", "a": "é"])
        let r = sent()
        XCTAssertEqual(r.url!.scheme, "https")
        XCTAssertEqual(r.url!.host, "example.test")
        let s = r.url!.absoluteString
        XCTAssertEqual(s, "https://example.test/api/functions/v1/hello/a%20b/c?a=%C3%A9&q=x%26y%3Dz%2B1")
    }

    func testNoQueryMeansNoQuestionMark() async throws {
        let c = try fnClient(ok())
        _ = try await c.functions.invoke("hello")
        XCTAssertEqual(sent().url!.absoluteString, "https://example.test/api/functions/v1/hello")
    }

    func testStructurallyUnsafeNamesAreRejectedBeforeAnyRequest() async throws {
        let c = try fnClient(ok())
        for bad in ["", "/hello", "hello/", "a//b", ".", "..", "a/../b", "a/./b", "hello?x=1", "hello#frag"] {
            do {
                _ = try await c.functions.invoke(bad)
                XCTFail("expected \(bad.debugDescription) to be rejected")
            } catch let e as BasefyioError {
                XCTAssertTrue(e.message.contains("invalid function name"), bad)
            }
        }
        XCTAssertTrue(FnProtocol.requests.isEmpty)
    }

    func testMethodsAndHeadersThatCouldSplitTheRequestAreRejectedBeforeAnyRequest() async throws {
        let c = try fnClient(ok())
        for bad in ["POST\r\nX-Evil: 1", "GET /x", "", "PO ST", "DELETE\n", "GE\u{0}T"] {
            do {
                _ = try await c.functions.invoke("f", method: bad)
                XCTFail("expected method \(bad.debugDescription) to be rejected")
            } catch let e as BasefyioError {
                XCTAssertTrue(e.message.contains("invalid method"), bad)
            }
        }
        for (name, value) in [("X-A", "1\r\nX-Evil: 2"), ("X-B", "line\nbreak"), ("X-C", "nul\u{0}"), ("Bad Name", "v"), ("X-D\r\n", "v"), ("", "v")] {
            do {
                _ = try await c.functions.invoke("f", headers: [name: value])
                XCTFail("expected header \(name.debugDescription) to be rejected")
            } catch let e as BasefyioError {
                XCTAssertTrue(e.message.contains("invalid"), name)
            }
        }
        XCTAssertTrue(FnProtocol.requests.isEmpty)
        // Ordinary headers and lower-case methods still go out.
        _ = try await c.functions.invoke("f", method: "patch", headers: ["X-Trace": "a b; c=d"])
        XCTAssertEqual(sent().httpMethod, "PATCH")
        XCTAssertEqual(sent().value(forHTTPHeaderField: "X-Trace"), "a b; c=d")
    }

    func testServerSlugRuleIsNotCheckedByTheClient() async throws {
        let c = try fnClient(ok())
        _ = try await c.functions.invoke("UPPER_Case")
        XCTAssertEqual(sent().url!.path, "/api/functions/v1/UPPER_Case")
    }

    func testDefaultMethodIsPostAndOthersAreSent() async throws {
        let c = try fnClient(ok())
        _ = try await c.functions.invoke("f")
        XCTAssertEqual(sent().httpMethod, "POST")
        for m in ["GET", "PUT", "PATCH", "DELETE"] {
            _ = try await c.functions.invoke("f", method: m)
            XCTAssertEqual(sent().httpMethod, m)
        }
    }

    // MARK: Headers

    func testApikeyIsAlwaysSentAndCannotBeOverridden() async throws {
        let c = try fnClient(ok(), headers: ["APIKEY": "client-wide"])
        _ = try await c.functions.invoke("f", headers: ["apikey": "evil", "ApiKey": "evil2"])
        XCTAssertEqual(sent().value(forHTTPHeaderField: "apikey"), "anon-key")
    }

    func testNoAuthorizationWithoutASession() async throws {
        let c = try fnClient(ok())
        _ = try await c.functions.invoke("f")
        XCTAssertNil(sent().value(forHTTPHeaderField: "Authorization"))
    }

    func testSessionBearerIsSentAndExplicitAuthorizationWins() async throws {
        let c = try fnClient(ok())
        c.auth.setAccessToken("user-token")
        _ = try await c.functions.invoke("f")
        XCTAssertEqual(sent().value(forHTTPHeaderField: "Authorization"), "Bearer user-token")
        _ = try await c.functions.invoke("f", headers: ["authorization": "Bearer other"])
        XCTAssertEqual(sent().value(forHTTPHeaderField: "Authorization"), "Bearer other")
    }

    func testPerCallHeadersBeatClientWideHeaders() async throws {
        let c = try fnClient(ok(), headers: ["X-Trace": "client", "X-Keep": "yes"])
        _ = try await c.functions.invoke("f", headers: ["x-trace": "call"])
        XCTAssertEqual(sent().value(forHTTPHeaderField: "X-Trace"), "call")
        XCTAssertEqual(sent().value(forHTTPHeaderField: "X-Keep"), "yes")
    }

    // MARK: Body

    func testNoBodyMeansNoBodyAndNoContentType() async throws {
        let c = try fnClient(ok())
        _ = try await c.functions.invoke("f")
        XCTAssertTrue(sentBody().isEmpty)
        XCTAssertNil(sent().value(forHTTPHeaderField: "Content-Type"))
    }

    func testEncodableBodyIsJson() async throws {
        let c = try fnClient(ok())
        _ = try await c.functions.invoke("f", body: .json(Greeting(name: "Ada", n: 3)))
        XCTAssertEqual(sent().value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertEqual(try JSONDecoder().decode(Greeting.self, from: sentBody()), Greeting(name: "Ada", n: 3))
    }

    func testTextBody() async throws {
        let c = try fnClient(ok())
        _ = try await c.functions.invoke("f", body: .text("héllo"))
        XCTAssertEqual(sent().value(forHTTPHeaderField: "Content-Type"), "text/plain; charset=utf-8")
        XCTAssertEqual(String(decoding: sentBody(), as: UTF8.self), "héllo")
    }

    func testBytesBodyDefaultsToOctetStreamAndAcceptsAContentType() async throws {
        let c = try fnClient(ok())
        let bytes = Data([0, 1, 2, 255])
        _ = try await c.functions.invoke("f", body: .data(bytes))
        XCTAssertEqual(sent().value(forHTTPHeaderField: "Content-Type"), "application/octet-stream")
        XCTAssertEqual(sentBody(), bytes)
        _ = try await c.functions.invoke("f", body: .data(bytes, contentType: "image/png"))
        XCTAssertEqual(sent().value(forHTTPHeaderField: "Content-Type"), "image/png")
    }

    func testCallerContentTypeWinsOverTheInferredOne() async throws {
        let c = try fnClient(ok())
        _ = try await c.functions.invoke("f", body: .json(Greeting(name: "a")), headers: ["content-type": "application/vnd.x+json"])
        XCTAssertEqual(sent().value(forHTTPHeaderField: "Content-Type"), "application/vnd.x+json")
        _ = try await c.functions.invoke("f", body: .text("x"), headers: ["Content-Type": "text/csv"])
        XCTAssertEqual(sent().value(forHTTPHeaderField: "Content-Type"), "text/csv")
    }

    // MARK: Success

    func testResponseExposesStatusHeadersBytesTextAndDecode() async throws {
        let c = try fnClient(.reply(201, ["Content-Type": "application/json", "X-Thing": "v"], Data(#"{"name":"Ada","n":7}"#.utf8)))
        let res = try await c.functions.invoke("f")
        XCTAssertEqual(res.status, 201)
        XCTAssertEqual(res.header("x-thing"), "v")
        XCTAssertEqual(res.header("X-THING"), "v")
        XCTAssertNil(res.header("missing"))
        XCTAssertEqual(res.data, Data(#"{"name":"Ada","n":7}"#.utf8))
        XCTAssertEqual(res.text, #"{"name":"Ada","n":7}"#)
        XCTAssertEqual(try res.decode(Greeting.self), Greeting(name: "Ada", n: 7))
        XCTAssertEqual((try res.json() as? [String: Any])?["n"] as? Int, 7)
    }

    func testGenericInvokeDecodesWithAnInjectedDecoder() async throws {
        let c = try fnClient(ok(#"{"user_name":"ada"}"#))
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let out = try await c.functions.invoke("f", as: Snake.self, decoder: decoder, body: .json(Greeting(name: "x")))
        XCTAssertEqual(out.userName, "ada")
        let c2 = try fnClient(ok(#"{"name":"Zed","n":1}"#))
        let plain: Greeting = try await c2.functions.invoke("f", as: Greeting.self)
        XCTAssertEqual(plain, Greeting(name: "Zed", n: 1))
    }

    func testBinaryBodyIsKeptIntact() async throws {
        let bytes = Data([0xff, 0x00, 0xfe])
        let c = try fnClient(.reply(200, ["Content-Type": "application/octet-stream"], bytes))
        let res = try await c.functions.invoke("f")
        XCTAssertEqual(res.data, bytes)
        XCTAssertNil(res.text)
    }

    func testValueViewFollowsTheContentType() async throws {
        let json = FunctionResponse(status: 200, headers: ["content-type": "Application/JSON; charset=utf-8"], data: Data(#"{"a":1}"#.utf8))
        guard case .json(let any) = json.value else { return XCTFail("expected json") }
        XCTAssertEqual((any as? [String: Any])?["a"] as? Int, 1)
        let text = FunctionResponse(status: 200, headers: ["Content-Type": "TEXT/plain"], data: Data("hi".utf8))
        guard case .text(let t) = text.value else { return XCTFail("expected text") }
        XCTAssertEqual(t, "hi")
        let sse = FunctionResponse(status: 200, headers: ["Content-Type": "text/event-stream"], data: Data("data: x".utf8))
        guard case .text = sse.value else { return XCTFail("expected text") }
        let png = Data([0x89, 0x50, 0xff])
        let image = FunctionResponse(status: 200, headers: ["Content-Type": "image/png"], data: png)
        guard case .bytes(let b) = image.value else { return XCTFail("expected bytes") }
        XCTAssertEqual(b, png)
        let none = FunctionResponse(status: 200, data: Data("x".utf8))
        guard case .bytes = none.value else { return XCTFail("no content type means bytes") }
        // A body that does not fit its declared type stays available as bytes.
        let bad = FunctionResponse(status: 200, headers: ["Content-Type": "application/json"], data: Data("not json".utf8))
        guard case .bytes = bad.value else { return XCTFail("invalid json falls back to bytes") }
        let badText = FunctionResponse(status: 200, headers: ["Content-Type": "text/plain"], data: Data([0xff, 0xfe]))
        guard case .bytes = badText.value else { return XCTFail("invalid utf-8 falls back to bytes") }
    }

    func testValueViewOnAnInvokedResponse() async throws {
        let c = try fnClient(ok(#"[1,2]"#))
        let res = try await c.functions.invoke("f")
        guard case .json(let any) = res.value else { return XCTFail("expected json") }
        XCTAssertEqual((any as? [Int]) ?? [], [1, 2])
    }

    // MARK: Errors

    private func fail(_ c: BasefyioClient) async -> FunctionsError? {
        do { _ = try await c.functions.invoke("f"); return nil } catch { return error as? FunctionsError }
    }

    func testRelayErrorByBfHeaderCarriesCodeAndMessage() async throws {
        let c = try fnClient(.reply(404, ["x-bf-relay-error": "true", "Content-Type": "application/json"],
                                    Data(#"{"code":"function_not_found","message":"No such function"}"#.utf8)))
        let e = await fail(c)
        XCTAssertEqual(e?.kind, .relay)
        XCTAssertEqual(e?.code, "function_not_found")
        XCTAssertEqual(e?.message, "No such function")
        XCTAssertEqual(e?.status, 404)
        XCTAssertEqual(e?.response?.status, 404)
        XCTAssertEqual(e?.basefyioError, BasefyioError("No such function", status: 404, code: "function_not_found"))
    }

    func testRelayErrorByXRelayErrorHeaderInAnyCase() async throws {
        for name in ["x-relay-error", "X-Relay-Error", "X-RELAY-ERROR", "X-Bf-Relay-Error"] {
            let c = try fnClient(.reply(504, [name: "true"], Data(#"{"code":"function_timeout","message":"too slow"}"#.utf8)))
            let e = await fail(c)
            XCTAssertEqual(e?.kind, .relay, name)
            XCTAssertEqual(e?.code, "function_timeout", name)
        }
    }

    func testRelayErrorWithANonJsonBodyIsStillRelay() async throws {
        let c = try fnClient(.reply(502, ["x-bf-relay-error": "true", "Content-Type": "text/html"], Data("<h1>Bad gateway</h1>".utf8)))
        let e = await fail(c)
        XCTAssertEqual(e?.kind, .relay)
        XCTAssertNil(e?.code)
        XCTAssertEqual(e?.status, 502)
        XCTAssertEqual(e?.response?.text, "<h1>Bad gateway</h1>")
        XCTAssertFalse(e?.message.isEmpty ?? true)
    }

    func testRelayHeaderNotTrueIsNotRelay() async throws {
        let c = try fnClient(.reply(500, ["x-bf-relay-error": "false"], Data("boom".utf8)))
        let e = await fail(c)
        XCTAssertEqual(e?.kind, .http)
    }

    func testFunctionsOwn404And500AreHttpWithTheBodyIntact() async throws {
        for status in [404, 500] {
            let body = #"{"error":"mine","extra":[1,2]}"#
            let c = try fnClient(.reply(status, ["Content-Type": "application/json", "X-Mine": "1"], Data(body.utf8)))
            let e = await fail(c)
            XCTAssertEqual(e?.kind, .http)
            XCTAssertEqual(e?.status, status)
            XCTAssertEqual(e?.response?.status, status)
            XCTAssertEqual(e?.response?.text, body)
            XCTAssertEqual(e?.response?.header("x-mine"), "1")
            XCTAssertEqual(e?.message, "mine")
        }
    }

    func testTransportFailureAndTimeoutAreTransport() async throws {
        for code in [URLError.Code.notConnectedToInternet, .timedOut] {
            let c = try fnClient(.fail(code))
            let e = await fail(c)
            XCTAssertEqual(e?.kind, .transport, "\(code)")
            XCTAssertNil(e?.status)
            XCTAssertNil(e?.response)
            XCTAssertEqual(e?.isCancellation, false)
        }
    }

    func testDefaultTimeoutIs150SecondsAndPerCallTimeoutIsUsed() async throws {
        let c = try fnClient(ok())
        _ = try await c.functions.invoke("f")
        XCTAssertEqual(sent().timeoutInterval, 150)
        _ = try await c.functions.invoke("f", timeout: 7)
        XCTAssertEqual(sent().timeoutInterval, 7)
    }

    func testCancellationCancelsTheRequestAndSurfacesAsTransport() async throws {
        let c = try fnClient(.hang)
        let task = Task { () -> FunctionsError? in
            do { _ = try await c.functions.invoke("f"); return nil } catch { return error as? FunctionsError }
        }
        while FnProtocol.requests.isEmpty { try await Task.sleep(nanoseconds: 5_000_000) }
        task.cancel()
        let e = await task.value
        XCTAssertEqual(e?.kind, .transport)
        XCTAssertEqual(e?.isCancellation, true)
        // stopLoading arrives asynchronously after the cancel, so poll briefly instead of reading it at once.
        var stopped = false
        for _ in 0..<200 where !stopped {
            stopped = FnProtocol.stopped
            if !stopped { try await Task.sleep(nanoseconds: 10_000_000) }
        }
        XCTAssertTrue(stopped, "the URLSession task must be cancelled")
    }

    // MARK: Streaming

    func testStreamYieldsTheFirstChunkBeforeTheBodyIsComplete() async throws {
        let c = try fnClient(.chunks(200, ["Content-Type": "text/event-stream"], first: Data("data: one\n\n".utf8)))
        let stream = try await c.functions.stream("f", body: .text("go"), timeout: 5)
        XCTAssertEqual(sent().httpMethod, "POST")
        XCTAssertEqual(sent().value(forHTTPHeaderField: "apikey"), "anon-key")
        var it = stream.makeAsyncIterator()
        let first = try await it.next()
        XCTAssertEqual(first.map { String(decoding: $0, as: UTF8.self) }, "data: one\n\n")
        // The body is still open here: finish it now.
        FnProtocol.live?.releaseRest(Data("data: two\n\n".utf8))
        var rest = Data()
        while let chunk = try await it.next() { rest.append(chunk) }
        XCTAssertEqual(String(decoding: rest, as: UTF8.self), "data: two\n\n")
    }

    func testStreamNon2xxIsReadToTheEndAndRaisedAsRelayOrHttp() async throws {
        var c = try fnClient(.reply(429, ["x-bf-relay-error": "true"], Data(#"{"code":"rate_limited","message":"slow down"}"#.utf8)))
        do {
            _ = try await c.functions.stream("f", timeout: 5)
            XCTFail("expected a throw")
        } catch let e as FunctionsError {
            XCTAssertEqual(e.kind, .relay)
            XCTAssertEqual(e.code, "rate_limited")
        }
        c = try fnClient(.reply(500, ["Content-Type": "text/plain"], Data("own failure".utf8)))
        do {
            _ = try await c.functions.stream("f", timeout: 5)
            XCTFail("expected a throw")
        } catch let e as FunctionsError {
            XCTAssertEqual(e.kind, .http)
            XCTAssertEqual(e.response?.text, "own failure")
        }
    }

    func testStreamTransportFailureIsTransport() async throws {
        let c = try fnClient(.fail(.cannotConnectToHost))
        do {
            _ = try await c.functions.stream("f", timeout: 5)
            XCTFail("expected a throw")
        } catch let e as FunctionsError {
            XCTAssertEqual(e.kind, .transport)
        }
    }

    func testStreamTimeoutCoversTheWaitForHeadersOnly() async throws {
        // Never answers: the timeout must fire while waiting for headers.
        var c = try fnClient(.hang)
        let started = Date()
        do {
            _ = try await c.functions.stream("f", timeout: 0.2)
            XCTFail("expected a timeout")
        } catch let e as FunctionsError {
            XCTAssertEqual(e.kind, .transport)
            XCTAssertFalse(e.isCancellation)
            XCTAssertLessThan(Date().timeIntervalSince(started), 5)
        }
        let stopped = await waitStopped()
        XCTAssertTrue(stopped, "a timed out wait must cancel the request")

        // Answers at once, then stays silent for longer than the timeout: the body must not be cut off.
        c = try fnClient(.chunks(200, ["Content-Type": "text/event-stream"], first: Data("data: one\n\n".utf8)))
        let stream = try await c.functions.stream("f", timeout: 0.2)
        XCTAssertGreaterThan(sent().timeoutInterval, 3600, "no idle timeout may apply to the body")
        var it = stream.makeAsyncIterator()
        _ = try await it.next()
        try await Task.sleep(nanoseconds: 600_000_000)
        FnProtocol.live?.releaseRest(Data("data: two\n\n".utf8))
        var rest = Data()
        while let chunk = try await it.next() { rest.append(chunk) }
        XCTAssertEqual(String(decoding: rest, as: UTF8.self), "data: two\n\n")
    }

    // MARK: Stream cancellation

    private func waitStopped() async -> Bool {
        for _ in 0..<200 {
            if FnProtocol.stopped { return true }
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
        return FnProtocol.stopped
    }

    func testBreakingOutOfAStreamStopsTheRequestEvenWhileTheStreamIsHeld() async throws {
        let c = try fnClient(.chunks(200, ["Content-Type": "text/event-stream"], first: Data("data: one\n\n".utf8)))
        let s = try await c.functions.stream("f", timeout: 5)
        for try await _ in s { break }
        let stopped = await waitStopped()
        XCTAssertTrue(stopped, "break must stop the request while `s` is still in scope")
        withExtendedLifetime(s) {}
    }

    func testDroppingAStreamStopsTheRequest() async throws {
        let c = try fnClient(.chunks(200, ["Content-Type": "text/event-stream"], first: Data("data: one\n\n".utf8)))
        do {
            let s = try await c.functions.stream("f", timeout: 5)
            var it = s.makeAsyncIterator()
            _ = try await it.next()
        }
        let stopped = await waitStopped()
        XCTAssertTrue(stopped, "dropping the stream must stop the request")
    }

    func testCancellingTheConsumerTaskStopsTheRequest() async throws {
        let c = try fnClient(.chunks(200, ["Content-Type": "text/event-stream"], first: Data("data: one\n\n".utf8)))
        let s = try await c.functions.stream("f", timeout: 5)
        let task = Task { () -> FunctionsError? in
            do { for try await _ in s {}; return nil } catch { return error as? FunctionsError }
        }
        while true {
            try await Task.sleep(nanoseconds: 5_000_000)
            if FnProtocol.live != nil { break }
        }
        try await Task.sleep(nanoseconds: 50_000_000)
        task.cancel()
        let e = await task.value
        XCTAssertEqual(e?.kind, .transport, "a cancelled stream must throw, not end normally")
        XCTAssertEqual(e?.isCancellation, true)
        let stopped = await waitStopped()
        XCTAssertTrue(stopped, "cancelling the consumer must stop the request")
        withExtendedLifetime(s) {}
    }

    /// Contract: chunks arrive as they are sent, without a line feed and without waiting for a buffer to fill.
    /// The content type is `application/octet-stream` on purpose: Apple's URL loading holds the response of a
    /// small `text/plain` body (and of a few other sniffed types) until 512 bytes have arrived, which is a
    /// platform behaviour that this test is not about (see the README, "Apple platforms").
    func testChunksWithoutLineFeedsArriveOneByOneBeforeTheLastIsSent() async throws {
        let c = try fnClient(.chunks(200, ["Content-Type": "application/octet-stream"], first: Data("tok1 ".utf8)))
        try await within(5) {
            let stream = try await c.functions.stream("f", timeout: 5)
            var it = stream.makeAsyncIterator()
            var lastSent = false
            let one = try await it.next()
            XCTAssertEqual(one.map { String(decoding: $0, as: UTF8.self) }, "tok1 ")
            XCTAssertFalse(lastSent, "the first chunk must arrive before the last is sent")
            try await Task.sleep(nanoseconds: 100_000_000)
            FnProtocol.live?.deliver(Data("tok2 ".utf8))
            let two = try await it.next()
            XCTAssertEqual(two.map { String(decoding: $0, as: UTF8.self) }, "tok2 ")
            XCTAssertFalse(lastSent)
            try await Task.sleep(nanoseconds: 100_000_000)
            lastSent = true
            FnProtocol.live?.releaseRest(Data("tok3".utf8))
            let three = try await it.next()
            XCTAssertEqual(three.map { String(decoding: $0, as: UTF8.self) }, "tok3")
            let end = try await it.next()
            XCTAssertNil(end)
        }
    }

#if !canImport(Darwin)
    /// Foundation on Linux is not Apple's: a small `text/plain` first chunk is delivered at once, not held until
    /// 512 bytes arrive. This pins the Linux side of the README's "Apple platforms" note; it is not compiled on
    /// Apple platforms, where that response is held (see the note).
    func testSmallTextPlainChunkIsNotHeldOnLinux() async throws {
        let c = try fnClient(.chunks(200, ["Content-Type": "text/plain"], first: Data("tok1 ".utf8)))
        try await within(5) {
            let stream = try await c.functions.stream("f", timeout: 5)
            var it = stream.makeAsyncIterator()
            let one = try await it.next()
            XCTAssertEqual(one.map { String(decoding: $0, as: UTF8.self) }, "tok1 ", "arrives before the rest is sent")
            try await Task.sleep(nanoseconds: 100_000_000)
            FnProtocol.live?.releaseRest(Data("tok2".utf8))
            let two = try await it.next()
            XCTAssertEqual(two.map { String(decoding: $0, as: UTF8.self) }, "tok2")
            let end = try await it.next()
            XCTAssertNil(end)
        }
    }
#endif

    func testStreamCutByConnectionLossThrowsTransport() async throws {
        let c = try fnClient(.chunks(200, ["Content-Type": "text/event-stream"], first: Data("data: one\n\n".utf8)))
        let stream = try await c.functions.stream("f", timeout: 5)
        var it = stream.makeAsyncIterator()
        _ = try await it.next()
        FnProtocol.live?.failRest(.networkConnectionLost)
        do {
            while try await it.next() != nil {}
            XCTFail("a cut stream must not end normally")
        } catch let e as FunctionsError {
            XCTAssertEqual(e.kind, .transport)
            XCTAssertFalse(e.isCancellation)
        }
    }

    func testStreamCutByCancellationOfTheConsumerThrowsCancellation() async throws {
        let c = try fnClient(.chunks(200, ["Content-Type": "text/event-stream"], first: Data("data: one\n\n".utf8)))
        let stream = try await c.functions.stream("f", timeout: 5)
        let task = Task { () -> (Int, FunctionsError?) in
            var n = 0
            do { for try await _ in stream { n += 1 }; return (n, nil) } catch { return (n, error as? FunctionsError) }
        }
        try await Task.sleep(nanoseconds: 150_000_000)
        task.cancel()
        let (n, e) = await task.value
        XCTAssertEqual(n, 1)
        XCTAssertEqual(e?.kind, .transport)
        XCTAssertEqual(e?.isCancellation, true)
        withExtendedLifetime(stream) {}
    }

    // MARK: Contract clarifications

    func testEmptyOrBlankPerCallAuthorizationIsIgnored() async throws {
        let c = try fnClient(ok())
        _ = try await c.functions.invoke("f", headers: ["Authorization": "  "])
        XCTAssertNil(sent().value(forHTTPHeaderField: "Authorization"))
        c.auth.setAccessToken("user-token")
        for value in ["", "   ", "\t"] {
            _ = try await c.functions.invoke("f", headers: ["authorization": value])
            XCTAssertEqual(sent().value(forHTTPHeaderField: "Authorization"), "Bearer user-token", "value: \(value.debugDescription)")
        }
    }

    func testRelayCodeMissingNullOrNumeric() async throws {
        let relay = ["x-bf-relay-error": "true"]
        var c = try fnClient(.reply(502, relay, Data(#"{"message":"no code"}"#.utf8)))
        var e = await fail(c)
        XCTAssertEqual(e?.kind, .relay)
        XCTAssertNil(e?.code)
        XCTAssertEqual(e?.message, "no code")
        c = try fnClient(.reply(502, relay, Data(#"{"code":null,"message":"null code"}"#.utf8)))
        e = await fail(c)
        XCTAssertNil(e?.code)
        XCTAssertEqual(e?.basefyioError.code, nil)
        c = try fnClient(.reply(502, relay, Data(#"{"code":1042,"message":"numeric"}"#.utf8)))
        e = await fail(c)
        XCTAssertEqual(e?.code, "1042")
    }

    func testNoBodyMeansNoContentTypeEvenWithAClientWideOne() async throws {
        let c = try fnClient(ok(), headers: ["Content-Type": "application/xml", "X-Keep": "yes"])
        _ = try await c.functions.invoke("f")
        XCTAssertNil(sent().value(forHTTPHeaderField: "Content-Type"))
        XCTAssertEqual(sent().value(forHTTPHeaderField: "X-Keep"), "yes")
        _ = try await c.functions.invoke("f", headers: ["content-type": "text/csv"])
        XCTAssertEqual(sent().value(forHTTPHeaderField: "Content-Type"), "text/csv")
        _ = try await c.functions.invoke("f", body: .text("x"))
        XCTAssertEqual(sent().value(forHTTPHeaderField: "Content-Type"), "text/plain; charset=utf-8")
    }

    func testFunctionsNeedsNoProjectId() throws {
        let c = try fnClient(ok())
        XCTAssertNil(c.projectId)
        _ = c.functions
        XCTAssertThrowsError(try c.storage())
    }
}
