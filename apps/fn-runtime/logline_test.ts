// A log line over the cap is cut with a marker that says how much was cut (feedback #616).
import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
Deno.env.set("FN_RUNTIME_TOKEN", "logline-test-token-0123456789");
Deno.env.set("FN_WORK_DIR", await Deno.makeTempDir({ prefix: "bf-logline-test-" }));
const { clipLine } = await import("./supervisor.ts");

Deno.test("a line within the cap is left alone", () => {
  const line = "x".repeat(10_000);
  assertEquals(clipLine(line), line);
});

Deno.test("a 20 KB line is cut at 10000 characters and marked with the count cut", () => {
  const out = clipLine("a".repeat(20_000));
  assertStringIncludes(out, "… [truncated 10000 chars]");
  assertEquals(out.startsWith("a".repeat(10_000) + "…"), true);
});
