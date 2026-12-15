// The deny list of a function keeps the egress proxy reachable (security re-review 2026-12-15, N3).
import { assert, assertEquals } from "jsr:@std/assert@1";
Deno.env.set("FN_RUNTIME_TOKEN", "net-test-token-0123456789");
Deno.env.set("FN_DENY_NET", "10.0.0.0/8,172.16.0.0/12");
Deno.env.set("FN_WORK_DIR", await Deno.makeTempDir({ prefix: "bf-net-test-" }));
const { denyNet, hostsLookup, withoutAddress } = await import("./supervisor.ts");

const ipToInt = (ip: string) => ip.split(".").reduce((n, o) => n * 256 + Number(o), 0);
const covers = (ranges: string[], ip: string) =>
  ranges.some((r) => {
    const [base, len = "32"] = r.split("/");
    const size = 2 ** (32 - Number(len));
    const start = ipToInt(base) - (ipToInt(base) % size);
    return ipToInt(ip) >= start && ipToInt(ip) < start + size;
  });

Deno.test("N3: a range without one address covers every other address of the range and not that one", () => {
  const parts = withoutAddress("10.0.0.0/8", "10.43.12.7");
  assertEquals(parts.length, 24);
  assert(!covers(parts, "10.43.12.7"));
  for (const ip of ["10.0.0.0", "10.43.12.6", "10.43.12.8", "10.255.255.255", "10.43.0.1", "10.42.0.5"]) assert(covers(parts, ip), ip);
  assert(!covers(parts, "11.0.0.0"));
  assertEquals(withoutAddress("192.168.0.0/16", "10.1.1.1"), ["192.168.0.0/16"]);
  assertEquals(withoutAddress("[fd00::1]", "10.1.1.1"), ["[fd00::1]"]);
});

Deno.test("N3: the proxy's address (literal or pinned in /etc/hosts) is never denied; the rest of the range is", () => {
  const hosts = "127.0.0.1 localhost\n10.43.12.7\tfn-egress.fn-system.svc fn-egress # pinned by the router\n";
  assertEquals(hostsLookup("fn-egress.fn-system.svc", hosts), ["10.43.12.7"]);
  assertEquals(hostsLookup("other", hosts), []);
  const deny = denyNet("http://p:tok@fn-egress.fn-system.svc:3128", hosts);
  const v4 = deny.filter((d) => /^\d/.test(d));
  assert(!covers(v4, "10.43.12.7"), "the proxy is denied");
  for (const ip of ["10.43.12.8", "10.0.0.1", "172.16.0.1", "169.254.169.254", "127.0.0.1"]) assert(covers(v4, ip), ip);
  // A literal proxy address works the same; without a proxy the ranges stay whole.
  assert(!covers(denyNet("http://p:t@10.43.12.9:3128", "").filter((d) => /^\d/.test(d)), "10.43.12.9"));
  assert(denyNet(undefined, "").includes("10.0.0.0/8"));
});

Deno.test("N3: deno accepts the split list and reaches the proxy address while the rest of the range stays denied", async () => {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (listener.addr as Deno.NetAddr).port;
  (async () => {
    for await (const c of listener) c.close();
  })();
  const deny = withoutAddress("127.0.0.0/8", "127.0.0.1").join(",");
  // Deny-listed addresses fail the permission check before any packet is sent, so 127.0.0.3 never times out.
  const probe = await Deno.makeTempFile({ suffix: ".ts" });
  await Deno.writeTextFile(probe, `const r: Record<string, string> = {}; for (const h of ["127.0.0.1", "127.0.0.3"]) { try { (await Deno.connect({ hostname: h, port: ${port} })).close(); r[h] = "ok"; } catch (e) { r[h] = (e as Error).name; } } console.log(JSON.stringify(r));`);
  // `deno run`, not `deno eval`: eval runs with every permission.
  const out = await new Deno.Command(Deno.execPath(), { args: ["run", "--no-config", "--allow-net", `--deny-net=${deny}`, probe], stdout: "piped", stderr: "piped" }).output();
  await Deno.remove(probe);
  const r = JSON.parse(new TextDecoder().decode(out.stdout).trim());
  listener.close();
  assertEquals(r["127.0.0.1"], "ok");
  assert(/NotCapable|PermissionDenied/.test(r["127.0.0.3"]), JSON.stringify(r));
});
