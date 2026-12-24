import assert from "node:assert/strict";
import { test } from "node:test";
import { chunkText, fold, markMatches, searchDocs, type SearchRecord } from "./docs-search-engine.ts";

const rec = (href: string, page: string, title: string, text: string, keywords = "", anchor?: string): SearchRecord => ({
  href,
  anchor,
  page,
  group: "G",
  title,
  text,
  keywords,
});

const INDEX: SearchRecord[] = [
  rec("/docs/storage", "Storage", "Storage", "Buckets hold files. A request passes through the access rule.", "files upload"),
  rec("/docs/api", "API Reference", "Select rows", "Translate a filter into a query. Use select, order and limit.", "rest", "select-rows"),
  rec("/docs/teams", "Team members and roles", "Joining a team", "Invite someone and they join the organization when they accept.", "invite", "joining"),
  rec("/docs/auth", "Authentication", "Email & password", "Sign in with signInWithPassword and signUp. Sign in again after a password reset.", "login mfa 2fa"),
  rec("/docs/connect", "External Database Access", "External Database Access", "Connect with psql, pgAdmin or DBeaver using the connection string."),
  rec("/docs/connect", "External Database Access", "Connection Pooling", "The pooler listens on port 6432.", "", "pooling"),
];

const first = (q: string) => searchDocs(INDEX, q).hits[0]?.record.title;

test("a term matches the start of a word, never the middle of one", () => {
  assert.equal(searchDocs(INDEX, "sse").hits.length, 0, '"sse" is inside "passes"');
  assert.equal(searchDocs(INDEX, "sla").hits.length, 0, '"sla" is inside "Translate"');
  assert.equal(first("pass"), "Email & password", "a prefix still finds the word");
});

test("camelCase parts are words", () => {
  assert.equal(first("password"), "Email & password");
  assert.equal(first("signinwith"), "Email & password");
});

test("a whole word outranks a prefix of a longer one", () => {
  const hits = searchDocs(INDEX, "join").hits.map((h) => h.record.title);
  assert.equal(hits[0], "Joining a team");
  assert.ok(searchDocs(INDEX, "sign").hits.length > 0);
});

test("every term has to match", () => {
  assert.equal(first("sign password"), "Email & password");
  assert.equal(searchDocs(INDEX, "sign bucket").hits.length, 0);
});

test("a title match beats a text match", () => {
  assert.equal(first("connection"), "Connection Pooling");
});

test("a typo is corrected to the nearest docs word, and the query is reported", () => {
  const r = searchDocs(INDEX, "conection");
  assert.equal(r.correctedTo, "connection");
  assert.equal(r.hits[0]?.record.page, "External Database Access");
  const swap = searchDocs(INDEX, "authentcation");
  assert.equal(swap.correctedTo, "authentication");
});

test("short or unknown words are left alone", () => {
  assert.equal(searchDocs(INDEX, "abc").correctedTo, undefined);
  assert.equal(searchDocs(INDEX, "zzzzzzzz").hits.length, 0);
  assert.equal(searchDocs(INDEX, "zzzzzzzz").correctedTo, undefined);
});

test("a section that is several records is one hit", () => {
  const long = [
    rec("/docs/x", "X", "Long section", "alpha beta", "", "long"),
    rec("/docs/x", "X", "Long section", "alpha gamma", "", "long"),
  ];
  assert.equal(searchDocs(long, "alpha").hits.length, 1);
});

test("chunkText cuts at sentences, keeps every character and never returns an empty piece", () => {
  const text = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} says something useful.`).join(" ");
  const parts = chunkText(text, 300);
  assert.ok(parts.length > 3);
  assert.ok(parts.every((p) => p.length > 0 && p.length <= 300));
  assert.equal(parts.join(" ").replace(/\s+/g, " "), text);
  assert.deepEqual(chunkText("short"), ["short"]);
  assert.deepEqual(chunkText(""), [""]);
});

const TURKISH: SearchRecord[] = [
  rec("/docs/connect", "Bağlantı", "Bağlantı havuzu", "İstemciler 6432 portuna bağlanır. Şifre değil, parola denir.", "connection pooling", "pooling"),
  rec("/docs/storage", "Depolama", "Bucket’lar", "Dosyaların sınırı planınıza bağlıdır.", "storage"),
];

test("another alphabet: accents need not be typed, and what is shown keeps them", () => {
  for (const q of ["bağlantı", "baglanti", "BAĞLANTI", "Baglantı"]) assert.equal(searchDocs(TURKISH, q).hits[0]?.record.anchor, "pooling", q);
  assert.equal(searchDocs(TURKISH, "istemciler").hits.length, 1);
  assert.equal(searchDocs(TURKISH, "sifre").hits.length, 1);
  assert.equal(searchDocs(TURKISH, "connection").hits[0]?.record.anchor, "pooling", "the English words of a translated page still find it");
  assert.equal(searchDocs(TURKISH, "lantı").hits.length, 0, "the middle of a word");
  assert.equal(searchDocs(TURKISH, "bağlnatı").correctedTo, "bağlantı");
  assert.equal(fold("İSTANBUL ığüşöç Ёлка").length, "İSTANBUL ığüşöç Ёлка".length, "positions hold");
});

test("scripts without spaces: a term matches inside a run of text", () => {
  const index = [rec("/docs/a", "接続", "接続プーリング", "プーラーはポート6432で待ち受けます。"), rec("/docs/b", "연결", "데이터베이스연결", "API를 호출합니다."), rec("/docs/c", "सुरक्षा", "नीतियाँ", "पंक्ति स्तर की सुरक्षा।")];
  const found = (q: string) => searchDocs(index, q).hits.map((h) => h.record.href);
  assert.deepEqual(found("ポート"), ["/docs/a"]);
  assert.deepEqual(found("연결"), ["/docs/b"]);
  assert.deepEqual(found("api"), ["/docs/b"]);
  assert.deepEqual(found("सुरक्षा"), ["/docs/c"]);
});

test("markMatches keeps the text and marks the start of words", () => {
  const marked = markMatches("Bağlantı ve ağ bağlantısı", "baglanti");
  assert.deepEqual(marked.filter((p) => p.match).map((p) => p.text), ["Bağlantı", "bağlantı"]);
  assert.equal(marked.map((p) => p.text).join(""), "Bağlantı ve ağ bağlantısı");
  assert.deepEqual(markMatches("passes", "sse"), [{ text: "passes", match: false }]);
  assert.deepEqual(markMatches("x", ""), [{ text: "x", match: false }]);
});
