import BasefyioKit
import SwiftUI
import UIKit

@main
struct BasefyioApp: App {
    private let client = ClientInfo(bundle: .main)
    @State private var model: SessionModel
    private var fetchStatus: @Sendable () async throws -> PlatformStatus
    private var testBrowser: SessionModel.Browser?

    init() {
        let device = DeviceDetails(
            name: UIDevice.current.name, model: Self.machine, osVersion: UIDevice.current.systemVersion
        )
        let model: SessionModel
        #if DEBUG
        if let script = SessionScript() {
            model = SessionModel(
                config: .current, client: client, device: device, store: script.store,
                transport: { try await script.respond(to: $0) }
            )
            testBrowser = script.browser
        } else {
            model = SessionModel(config: .current, client: client, device: device)
        }
        #else
        model = SessionModel(config: .current, client: client, device: device)
        #endif

        _model = State(initialValue: model)
        fetchStatus = { try await model.platformStatus() }
        #if DEBUG
        if let script = StatusScript.fromLaunchArguments() { fetchStatus = { try await script.next() } }
        #endif
    }

    var body: some Scene {
        WindowGroup {
            RootView(model: model, client: client, testBrowser: testBrowser, fetchStatus: fetchStatus)
        }
    }

    /// For example `iPhone18,1`.
    private static var machine: String {
        var system = utsname()
        uname(&system)
        return withUnsafeBytes(of: &system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }
}
