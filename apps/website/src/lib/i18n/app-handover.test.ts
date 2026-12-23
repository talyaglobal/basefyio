import { test } from "node:test";
import assert from "node:assert/strict";
import { handOverCookie, isAppAddress, onLinkClick, type ShownPage } from "./app-handover.ts";

const APP = "https://app.basefyio.com";
const page: ShownPage = { lang: "tr", source: "country", hostname: "docs.basefyio.com", protocol: "https:" };

test("only the dashboard's own origin counts", () => {
  for (const href of [APP, `${APP}/signup?plan=pro`, `${APP}/login`]) assert.equal(isAppAddress(href, APP), true, href);
  for (const href of ["https://basefyio.com/pricing", "https://app.basefyio.com.example.org/", "http://app.basefyio.com/", "/signup", "mailto:a@b.example", "", null, undefined]) {
    assert.equal(isAppAddress(href, APP), false, String(href));
  }
  assert.equal(isAppAddress("http://localhost:3000/login", "http://localhost:3000"), true);
  assert.equal(isAppAddress("http://localhost:3002/docs", "http://localhost:3000"), false);
});

test("the cookie: the language on screen, for the session, on the shared domain", () => {
  assert.equal(handOverCookie(page), "bf_site_locale=tr; Path=/; SameSite=Lax; Domain=.basefyio.com; Secure");
  assert.equal(handOverCookie({ ...page, lang: "en" }), "bf_site_locale=en; Path=/; SameSite=Lax; Domain=.basefyio.com; Secure");
  assert.equal(handOverCookie({ ...page, hostname: "localhost", protocol: "http:" }), "bf_site_locale=tr; Path=/; SameSite=Lax");
});

test("a page in one language says nothing about the reader", () => {
  for (const source of ["none", null, ""]) assert.equal(handOverCookie({ ...page, source }), null);
  assert.equal(handOverCookie({ ...page, lang: "xx" }), null);
});

test("a click or a middle click anywhere inside such a link hands over, nothing else does", () => {
  const run = (button: number, href: string | null) => {
    let calls = 0;
    const target = { closest: () => (href === null ? null : { href }) } as unknown as EventTarget;
    onLinkClick({ button, target }, APP, () => { calls += 1; });
    return calls;
  };
  assert.equal(run(0, `${APP}/signup`), 1);
  assert.equal(run(1, `${APP}/signup`), 1);
  assert.equal(run(2, `${APP}/signup`), 0);
  assert.equal(run(0, "https://basefyio.com/pricing"), 0);
  assert.equal(run(0, null), 0);
  onLinkClick({ button: 0, target: null }, APP, () => assert.fail("no target"));
});
