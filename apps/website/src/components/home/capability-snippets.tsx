import { Link2, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import type { CSSProperties } from "react";
import { formatFigure } from "@/lib/i18n/numbers";
import { Badge } from "@/ui/badge";
import { cx } from "@/ui/cx";
import { DataGrid } from "@/ui/data-grid";
import { Glyph } from "@/ui/glyph";
import { CodeLines } from "./code-lines";
import motion from "./motion.module.css";
import { RLS_POLICY } from "./sample";

/*
 * The artefact of each capability cell: a small piece of the real thing. Calls, routes, option
 * names and limits are copied from the docs named beside each one (content/docs/*.mdx); values
 * that a project would produce (rows, file names, scores, times) are sample data and say so.
 */

/** Database: the todos table with typed headers, and the policy that guards it (security.mdx). */
export async function DatabaseSnippet() {
  const t = await getTranslations("home.snippets");
  return (
    <div className="flex h-full flex-col gap-4">
      <div className="overflow-hidden rounded-[10px] border border-border bg-background shadow-soft-sm">
        {/* The badge takes a second line when its words do not fit beside the table name. */}
        <div className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-1">
          <Glyph name="database" size={16} className="text-brand-text" />
          {/* i18n-lint-disable-next-line -- table name */}
          <span className="font-bf-mono text-body-sm font-medium text-foreground">todos</span>
          <Badge tone="brand" className="ml-auto gap-1">
            <ShieldCheck aria-hidden="true" size={12} strokeWidth={1.75} />
            {t("rls")}
          </Badge>
        </div>
        <DataGrid
          label={t("tableLabel", { table: "todos" })}
          columns={[
            { name: "title", type: "text" },
            { name: "user_id", type: "uuid", mono: true },
            { name: "done", type: "bool", mono: true },
          ]}
          rows={[
            ["Write the welcome e-mail", "6d1f…02aa", "false"],
            ["Resize avatars on upload", "6d1f…02aa", "false"],
            ["Invite the design team", "b83c…9e14", "true"],
          ]}
        />
      </div>
      <div className="overflow-hidden rounded-[10px] border border-border bg-background shadow-soft-sm">
        <div className="flex h-9 items-center justify-between border-b border-border px-3 text-body-sm">
          <span className="font-bf-mono text-foreground">policies.sql</span>
          <span className="text-caption text-faint">{t("sqlEditor")}</span>
        </div>
        <CodeLines code={RLS_POLICY} lang="sql" label={t("policyLabel")} numbers />
      </div>
    </div>
  );
}

/** Auth: a sign-in card with the two providers the docs walk through and a magic-link code (auth.mdx). */
export function AuthSnippet() {
  const t = useTranslations("home.snippets");
  const code = ["4", "8", "2", "9", "1"];
  return (
    <div className="flex h-full items-center justify-center">
      <div
        role="img"
        aria-label={t("signInCardLabel")}
        className="w-full max-w-[20rem] rounded-lg border border-border bg-background p-5 shadow-soft"
      >
        <p className="text-title-sm text-foreground">{t("signInTitle", { project: "todo-app" })}</p>
        <p className="mt-1 text-body-sm text-muted-foreground">{t("sampleApp")}</p>
        <div className="mt-4 flex flex-col gap-2">
          {["Google", "GitHub"].map((provider) => (
            <span
              key={provider}
              className="flex h-9 items-center justify-center rounded-[10px] border border-border-strong bg-background text-body-sm font-medium text-foreground shadow-raised"
            >
              {t("continueWith", { provider })}
            </span>
          ))}
        </div>
        <div className="my-4 flex items-center gap-3 text-caption text-faint">
          <span className="h-px flex-1 bg-border" />
          {t("orCode")}
          <span className="h-px flex-1 bg-border" />
        </div>
        <span className="flex h-9 items-center rounded-[10px] border border-border bg-subtle px-3 text-body-sm text-muted-foreground">
          jane@example.com
        </span>
        <div className="mt-3 grid grid-cols-6 gap-1.5">
          {code.map((d, i) => (
            <span
              key={i}
              className="flex h-10 items-center justify-center rounded-[8px] border border-border-strong bg-background font-bf-mono text-prose text-foreground"
            >
              {d}
            </span>
          ))}
          <span className="flex h-10 items-center justify-center rounded-[8px] border-2 border-brand bg-background text-prose text-foreground">
            <span className={cx(motion.cursor, "text-brand-text")} />
          </span>
        </div>
      </div>
    </div>
  );
}

/** Functions: a whole function, and the two commands that ship and call it (functions.mdx). */
export async function FunctionSnippet() {
  const t = await getTranslations("home.snippets");
  const code = `export default {
  async fetch(req: Request) {
    const { name } = await req.json();
    return Response.json({ message: \`Hello, \${name}!\` });
  },
};`;
  const commands = `basefyio functions deploy hello
basefyio functions invoke hello --data '{"name":"Ada"}'`;
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex-1 overflow-hidden rounded-[10px] border border-border bg-background shadow-soft-sm">
        <div className="flex h-9 items-center gap-2 border-b border-border px-3 text-body-sm">
          <Glyph name="functions" size={16} className="text-brand-text" />
          <span className="font-bf-mono text-foreground">functions/hello/index.ts</span>
        </div>
        <CodeLines code={code} lang="typescript" label={t("functionLabel")} numbers />
      </div>
      <div className="overflow-hidden rounded-[10px] border border-border bg-background shadow-soft-sm">
        <CodeLines code={commands} lang="bash" label={t("deployLabel")} />
      </div>
    </div>
  );
}

/** Storage: a private bucket and a signed URL with its expiry (storage.mdx: 60 s to 7 days, default 1 hour). */
export async function StorageSnippet() {
  const [t, locale] = await Promise.all([getTranslations("home.snippets"), getLocale()]);
  const files = [
    { name: "jane.png", type: "image/png", size: "182 KB" },
    { name: "sam.jpg", type: "image/jpeg", size: "96 KB" },
    { name: "team-photo.webp", type: "image/webp", size: `${formatFigure("1.2", locale)} MB` },
  ];
  const signed = `await bf.storage.from('avatars')
  .createSignedUrl('jane.png', {
    expiresIn: 3600, // seconds
  });`;
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="overflow-hidden rounded-[10px] border border-border bg-background shadow-soft-sm">
        <div className="flex h-9 items-center gap-2 border-b border-border px-3">
          <Glyph name="storage" size={16} className="text-brand-text" />
          {/* i18n-lint-disable-next-line -- bucket name */}
          <span className="font-bf-mono text-body-sm font-medium text-foreground">avatars</span>
          <Badge className="ml-auto">{t("bucketPrivate")}</Badge>
        </div>
        <ul className="divide-y divide-border text-body-sm">
          {files.map((f) => (
            <li key={f.name} className="flex h-8 items-center gap-3 px-3">
              <span className="min-w-0 flex-1 truncate font-bf-mono text-foreground">{f.name}</span>
              <span className="hidden text-faint sm:inline lg:hidden xl:inline">{f.type}</span>
              <span className="w-14 text-right tabular-nums text-muted-foreground">{f.size}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-1 flex-col overflow-hidden rounded-[10px] border border-border bg-background shadow-soft-sm">
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-body-sm">
          <Link2 aria-hidden="true" size={16} strokeWidth={1.75} className="shrink-0 text-brand-text" />
          <span className="text-foreground">{t("signedUrl")}</span>
          <span className="ml-auto text-caption text-faint">{t("signedUrlRange")}</span>
        </div>
        <CodeLines code={signed} lang="javascript" label={t("signedUrlLabel")} />
      </div>
    </div>
  );
}

/** Realtime: change events arriving over server-sent events, and who is present (realtime.mdx). */
export function RealtimeSnippet() {
  const t = useTranslations("home.snippets");
  const events = [
    { type: "INSERT", entity: "todos", detail: '"Plan the launch"' },
    { type: "UPDATE", entity: "todos", detail: '{ "done": true }' },
    { type: "INSERT", entity: "messages", detail: '"See you at 3"' },
    { type: "DELETE", entity: "todos", detail: "id 8b07…14d2" },
    { type: "presence", entity: "room-1", detail: "join AK" },
  ];
  const tone: Record<string, string> = {
    INSERT: "text-success-text",
    UPDATE: "text-brand-text",
    DELETE: "text-danger-text",
    presence: "text-muted-foreground",
  };
  const people = ["JD", "AK", "MS"];
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-[10px] border border-border bg-background shadow-soft-sm">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-body-sm">
        <svg aria-hidden="true" viewBox="0 0 8 8" width="8" height="8" className="shrink-0 text-success-text">
          <circle cx="4" cy="4" r="4" fill="currentColor" />
        </svg>
        <span className="text-foreground">{t("serverSentEvents")}</span>
        <span className="ml-auto flex items-center gap-1" role="img" aria-label={t("presenceLabel")}>
          {people.map((p) => (
            <span
              key={p}
              className="flex size-6 items-center justify-center rounded-[6px] border border-border bg-subtle text-caption text-muted-foreground"
            >
              {p}
            </span>
          ))}
        </span>
      </div>
      <ol className="flex flex-1 flex-col gap-0.5 p-2 font-bf-mono text-body-sm" aria-label={t("eventsLabel")}>
        {events.map((e, i) => (
          <li
            key={i}
            className={cx(i >= 2 && motion.arrive, "flex items-center gap-2 rounded-[6px] px-1.5 py-1", i === 0 && "bg-subtle")}
            style={i >= 2 ? ({ "--arrive-delay": `${(i - 2) * 1.6}s` } as CSSProperties) : undefined}
          >
            <span className={cx("w-16 shrink-0 text-caption", tone[e.type])}>{e.type}</span>
            <span className="shrink-0 text-muted-foreground">{e.entity}</span>
            <span className="min-w-0 truncate text-foreground">{e.detail}</span>
          </li>
        ))}
      </ol>
      <div className="flex h-9 shrink-0 items-center border-t border-border px-3 font-bf-mono text-caption text-muted-foreground">
        <span className="truncate">GET /api/realtime/v1/stream</span>
      </div>
    </div>
  );
}

/** Document stores: one document of a collection; the fields sit under data, the id is a UUID (document-stores.mdx). */
export async function DocumentSnippet() {
  const t = await getTranslations("home.snippets");
  const doc = `{
  "id": "5c1e…7b20",
  "data": {
    "title": "Plan the launch",
    "tags": ["work", "q1"],
    "done": false,
    "due": "2026-12-20"
  }
}`;
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-[10px] border border-border bg-background shadow-soft-sm">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-body-sm">
        <Glyph name="documents" size={16} className="text-brand-text" />
        <span className="font-bf-mono text-foreground">bf.collection(&apos;notes&apos;)</span>
      </div>
      <CodeLines code={doc} lang="json" label={t("documentLabel")} />
    </div>
  );
}

/** A fixed, made-up scatter of stored vectors: the query, its three nearest and the rest. */
const POINTS: Array<[number, number]> = [
  [16, 18], [46, 12], [78, 26], [112, 14], [148, 22], [28, 48], [134, 52], [156, 74],
  [14, 84], [40, 104], [150, 112], [20, 132], [52, 150], [92, 154], [126, 146], [158, 150],
  [64, 38], [104, 44], [30, 70],
];
const QUERY: [number, number] = [88, 94];
const NEAREST: Array<[number, number]> = [
  [68, 108],
  [112, 104],
  [84, 68],
];

/** AI and vectors: a search by meaning and its three nearest results (ai.mdx: /embeddings/search). */
export function VectorSnippet() {
  const t = useTranslations("home.snippets");
  const results = [
    { content: t("resultReset"), distance: "0.12" },
    { content: t("resultEmail"), distance: "0.31" },
    { content: t("resultTwoFactor"), distance: "0.38" },
  ];
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-[10px] border border-border bg-background shadow-soft-sm">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 font-bf-mono text-body-sm">
        <span className="text-success-text">POST</span>
        <span className="truncate text-foreground">/embeddings/search</span>
        <span className="ml-auto hidden truncate text-muted-foreground xl:inline">{t("searchQuery")}</span>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 sm:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
        <div className="flex items-center justify-center border-b border-border bg-subtle p-2 sm:border-b-0 sm:border-r">
          <svg
            viewBox="0 0 170 166"
            role="img"
            aria-label={t("vectorsLabel")}
            className="block h-32 w-full sm:h-full sm:max-h-48"
          >
            {NEAREST.map(([x, y], i) => (
              <line key={i} x1={QUERY[0]} y1={QUERY[1]} x2={x} y2={y} className="stroke-brand-text" strokeWidth="1.5" strokeDasharray="3 3" />
            ))}
            {POINTS.map(([x, y], i) => (
              <circle key={i} cx={x} cy={y} r="4" className="fill-border-strong" />
            ))}
            {NEAREST.map(([x, y], i) => (
              <circle key={i} cx={x} cy={y} r="5.5" className="fill-brand-subtle-strong stroke-brand-text" strokeWidth="1.5" />
            ))}
            <circle cx={QUERY[0]} cy={QUERY[1]} r="11" className="fill-brand-subtle-strong" />
            <circle cx={QUERY[0]} cy={QUERY[1]} r="6" className="fill-brand" />
          </svg>
        </div>
        <ol className="flex flex-col divide-y divide-border text-body-sm" aria-label={t("resultsLabel")}>
          {results.map((r) => (
            <li key={r.distance} className="flex flex-1 flex-col justify-center gap-0.5 px-3 py-2">
              <span className="line-clamp-1 text-foreground [html:not([lang=en])_&]:line-clamp-2">{r.content}</span>
              <span className="font-bf-mono text-caption tabular-nums text-muted-foreground">{t("distance", { value: r.distance })}</span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

/** Flows: a scheduled trigger and two actions, each with the result of its last run (flows.mdx). */
export function FlowSnippet() {
  const t = useTranslations("home.snippets");
  const steps = [
    { kind: t("trigger"), name: "schedule", detail: "0 6 * * *  (UTC)", result: null },
    { kind: t("action", { number: 1 }), name: "sql.read", detail: "select count(*) from todos", result: "ok" },
    { kind: t("action", { number: 2 }), name: "http.request", detail: "POST example.com/hook", result: "200" },
  ];
  return (
    <ol className="flex h-full flex-col" aria-label={t("flowLabel")}>
      {steps.map((s, i) => (
        <li key={s.kind} className="flex flex-col">
          {i > 0 ? <span aria-hidden="true" className="ml-[1.4rem] h-3 w-px bg-border-strong" /> : null}
          <div
            className={cx(
              "flex items-center gap-3 rounded-[10px] border bg-background px-3 py-2.5 shadow-soft-sm",
              i === 0 ? "border-brand-border" : "border-border",
            )}
          >
            <Glyph name={i === 0 ? "flows" : "status"} size={18} className={i === 0 ? "text-brand-text" : "text-faint"} />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-caption text-faint">
                {s.kind} · <span className="font-bf-mono text-muted-foreground">{s.name}</span>
              </span>
              <span className="truncate font-bf-mono text-body-sm text-foreground">{s.detail}</span>
            </div>
            {s.result ? (
              <Badge tone="success" className="tabular-nums">
                {s.result}
              </Badge>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Backups: fourteen nightly backups (kept 14 days) with one picked to restore (backups.mdx). */
export function BackupSnippet() {
  const t = useTranslations("home.snippets");
  const nights = 14;
  const picked = 10;
  return (
    <div className="flex h-full flex-col justify-between gap-4">
      <svg
        viewBox="0 0 196 64"
        role="img"
        aria-label={t("backupsLabel")}
        className="block w-full"
      >
        {Array.from({ length: nights }, (_, i) => {
          const col = i % 7;
          const row = Math.floor(i / 7);
          const cx = 14 + col * 28;
          const cy = 16 + row * 32;
          if (i === picked) {
            return (
              <g key={i}>
                <circle cx={cx} cy={cy} r="11" className="fill-gold-subtle stroke-gold" strokeWidth="2" />
                <circle cx={cx} cy={cy} r="5" className="fill-gold" />
              </g>
            );
          }
          return <circle key={i} cx={cx} cy={cy} r="5" className="fill-brand-subtle-strong stroke-brand-text" strokeWidth="1.25" />;
        })}
      </svg>
      <ul aria-hidden="true" className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted-foreground">
        <li className="flex items-center gap-1.5">
          <svg viewBox="0 0 10 10" width="10" height="10">
            <circle cx="5" cy="5" r="4" className="fill-brand-subtle-strong stroke-brand-text" strokeWidth="1.25" />
          </svg>
          {t("nightlyBackup")}
        </li>
        <li className="flex items-center gap-1.5">
          <svg viewBox="0 0 10 10" width="10" height="10">
            <circle cx="5" cy="5" r="4" className="fill-gold" />
          </svg>
          {t("restorePoint")}
        </li>
      </ul>
      <div className="flex flex-col gap-1 border-t border-border pt-3 text-body-sm">
        <span className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">{t("nightlyKept")}</span>
          <span className="tabular-nums text-foreground">{t("keptDays", { days: nights })}</span>
        </span>
        <span className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">{t("restoreTo")}</span>
          <span className="text-foreground">{t("newProject")}</span>
        </span>
      </div>
    </div>
  );
}
