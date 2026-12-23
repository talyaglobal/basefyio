import type { Metadata } from "next";
import { ChevronLeft, ChevronRight, Mail } from "lucide-react";
import { ClientMessages } from "@/components/i18n/client-messages";
import { SiteShell } from "@/components/site-shell";
import { Badge, type BadgeTone } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Link } from "@/ui/link";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";
import { getPublicApiUrl } from "@/lib/site-url";
import { pageAddresses } from "@/lib/i18n/alternates";
import { getSiteLocale } from "@/lib/i18n/server";
import { getStatusOrigin, statusUrl } from "@/lib/public-hosts";
import { ogLocale } from "@/lib/seo/site";
import { getStatusFetchEndpoints } from "@/lib/status-endpoints";
import { fetchFirstJson } from "@/lib/upstream-json";
import type {
  ComponentState,
  ComponentStatus,
  DayFigure,
  IncidentView,
  MonthComponent,
  PublicStatus,
  StatusHistory,
  TrackedComponent,
} from "@/lib/status-types";
import { SubscribeUpdates } from "./subscribe-form";

const TITLE = "basefyio status";
const DESCRIPTION =
  "Live availability of the basefyio platform: API, dashboard, auth, database endpoint, storage and realtime, measured every 30 seconds, with monthly history and incidents.";
const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "support@talyasmart.com";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { locale, enabled } = await getSiteLocale();
  const { canonical: url, languages, contentLocale } = pageAddresses({ url: statusUrl(), path: "/status", locale, enabled });
  return {
    title: { absolute: TITLE },
    description: DESCRIPTION,
    alternates: { canonical: url, ...(languages ? { languages } : {}) },
    openGraph: { title: TITLE, description: DESCRIPTION, url, type: "website", ...(contentLocale === "en" ? {} : { locale: ogLocale(contentLocale) }) },
    twitter: { card: "summary", title: TITLE, description: DESCRIPTION },
    robots: { index: true, follow: true },
  };
}

/**
 * The last good payloads, kept in the server process for two days so the
 * page shows the last known state when the API cannot be reached, instead
 * of an error — a status page that is down with the platform tells nobody
 * anything. The key carries the requested month, so the map keeps at most
 * SNAPSHOT_MAX_ENTRIES of them, the oldest written going first.
 */
const SNAPSHOT_MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;
const SNAPSHOT_MAX_ENTRIES = 24;
const snapshots = new Map<string, { at: number; data: unknown }>();

function remember(path: string, data: unknown): void {
  snapshots.delete(path);
  snapshots.set(path, { at: Date.now(), data });
  while (snapshots.size > SNAPSHOT_MAX_ENTRIES) {
    const oldest = snapshots.keys().next().value;
    if (oldest === undefined) break;
    snapshots.delete(oldest);
  }
}

/**
 * One time budget for all the candidate endpoints, so a hung upstream cannot
 * hold the render open (see UPSTREAM_BUDGET_MS in the home page); on timeout
 * the page falls back to the snapshot, as when no endpoint answers.
 */
const UPSTREAM_BUDGET_MS = 2500;

async function loadJson<T>(path: string, accept: (v: T) => boolean): Promise<{ data: T | null; fromSnapshot: boolean }> {
  const data = await fetchFirstJson<T>(
    path.startsWith("history") ? "status-history" : `status-${path}`,
    getStatusFetchEndpoints(path),
    { next: { revalidate: 30 }, headers: { "User-Agent": "basefyio-website/1.0 (+status page)" } },
    UPSTREAM_BUDGET_MS,
    accept,
    0, // No old answer passed off as current: the snapshot below says that it is one.
  );
  if (data) {
    remember(path, data);
    return { data, fromSnapshot: false };
  }
  const snap = snapshots.get(path);
  if (snap && Date.now() - snap.at < SNAPSHOT_MAX_AGE_MS) return { data: snap.data as T, fromSnapshot: true };
  return { data: null, fromSnapshot: false };
}

// ── Presentation helpers ───────────────────────────────────────────────────

const STATE_LABEL: Record<ComponentState, string> = {
  operational: "Operational",
  degraded: "Degraded",
  down: "Down",
  unknown: "No data",
};

const STATE_TONE: Record<ComponentState, BadgeTone> = {
  operational: "success",
  degraded: "warning",
  down: "danger",
  unknown: "neutral",
};

const OVERALL: Record<ComponentState, { title: string; text: string }> = {
  operational: {
    title: "All systems operational",
    text: "Every indicator passed its latest check.",
  },
  degraded: {
    title: "Some systems are degraded",
    text: "A check failed in the last few minutes, or an incident is open. Details below.",
  },
  down: {
    title: "Service disruption",
    text: "At least one indicator is down right now. Follow the open incident below.",
  },
  unknown: {
    title: "No measurements yet",
    text: "No probe has reported in the last five minutes; the figures below are the last ones recorded.",
  },
};

function pct(v: number | null): string {
  return v === null ? "—" : `${v.toFixed(v >= 99.99 ? 3 : 2)} %`;
}

function dayClass(d: DayFigure): string {
  if (d.future) return "border border-dashed border-border-strong";
  if (d.availabilityPct === null) return "bg-active";
  if (d.availabilityPct >= 99.9) return "bg-success";
  if (d.availabilityPct >= 99) return "bg-warning";
  return "bg-danger";
}

function dayTitle(d: DayFigure): string {
  if (d.future) return `${d.day}: not yet`;
  if (d.availabilityPct === null) return `${d.day}: no measurements`;
  return `${d.day}: ${d.availabilityPct} % · ${d.downMinutes} min down of ${d.totalMinutes} observed`;
}

function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" }) + " UTC";
}

function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });
}

function durationLabel(startIso: string, endIso: string | null): string {
  const ms = (endIso ? new Date(endIso).getTime() : Date.now()) - new Date(startIso).getTime();
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

// ── Pieces ─────────────────────────────────────────────────────────────────

function DayBars({ days, label }: { days: DayFigure[]; label: string }) {
  return (
    <div className="mt-3 flex h-5 gap-[2px]" role="img" aria-label={`${label}: one square per day`}>
      {days.map((d) => (
        <span key={d.day} className={`min-w-0 flex-1 rounded-[2px] ${dayClass(d)}`} title={dayTitle(d)} />
      ))}
    </div>
  );
}

function CoversList({ items, noun }: { items: string[]; noun: string }) {
  if (items.length === 0) return null;
  return (
    <details className="group inline-block">
      <summary className="cursor-pointer list-none text-body-sm text-muted-foreground hover:text-foreground">
        {items.length} {noun}
        {items.length === 1 ? "" : "s"} <span aria-hidden="true">›</span>
      </summary>
      <ul className="mt-1 space-y-0.5 text-body-sm text-muted-foreground">
        {items.map((c) => (
          <li key={c} className="flex gap-2">
            <span aria-hidden="true">·</span>
            <span>{c}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function MetBadge({ met, targetPct }: { met: boolean | null; targetPct: number }) {
  if (met === null) return <span className="text-body-sm text-muted-foreground">target {targetPct} %</span>;
  return met ? <Badge tone="success">Met {targetPct} %</Badge> : <Badge tone="danger">Missed {targetPct} %</Badge>;
}

function ProbeRow({ live, month }: { live: ComponentStatus; month: MonthComponent | undefined }) {
  const days = month?.days ?? live.days;
  const availability = month ? month.availabilityPct : live.month.availabilityPct;
  return (
    <li className="border-b border-border py-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-prose font-medium">{live.label}</span>
          <Badge tone={STATE_TONE[live.state]}>{STATE_LABEL[live.state]}</Badge>
          <CoversList items={live.covers} noun="check" />
        </div>
        <span className="text-prose font-medium tabular-nums">{pct(availability)}</span>
      </div>
      <DayBars days={days} label={live.label} />
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-body-sm text-muted-foreground">
        <span>{days[0]?.day}</span>
        <span className="flex flex-wrap items-center gap-x-3">
          {month && <MetBadge met={month.met} targetPct={month.targetPct} />}
          <span>90 days {pct(live.last90d.availabilityPct)}</span>
          {live.latencyMs !== null && <span>{live.latencyMs} ms</span>}
        </span>
        <span>{days[days.length - 1]?.day}</span>
      </div>
    </li>
  );
}

function TrackedRow({ t }: { t: TrackedComponent }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border py-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-prose font-medium">{t.label}</span>
        <CoversList items={t.covers} noun="area" />
      </div>
      <Badge tone={STATE_TONE[t.state]}>{STATE_LABEL[t.state]}</Badge>
    </li>
  );
}

function IncidentItem({ i, labels }: { i: IncidentView; labels: Record<string, string> }) {
  const rule = i.excludedFromSlo
    ? "border-border-strong"
    : i.status === "RESOLVED"
      ? "border-border-strong"
      : i.impact === "CRITICAL" || i.impact === "MAJOR"
        ? "border-danger"
        : "border-warning";
  return (
    <li className={`border-l-2 pl-4 ${rule}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <Heading level={3} size="doc-h3">
          {i.title}
        </Heading>
        <Badge>
          {i.excludedFromSlo ? "Maintenance" : i.status.charAt(0) + i.status.slice(1).toLowerCase()}
          {i.impact !== "NONE" && !i.excludedFromSlo && <> · {i.impact.toLowerCase()} impact</>}
        </Badge>
      </div>
      <p className="mt-1 text-body-sm text-muted-foreground">
        {fmtDateTime(i.startedAt)}
        {i.resolvedAt ? <> → {fmtDateTime(i.resolvedAt)} · {durationLabel(i.startedAt, i.resolvedAt)}</> : <> · ongoing for {durationLabel(i.startedAt, null)}</>}
        {i.components.length > 0 && <> · {i.components.map((c) => labels[c] ?? c).join(", ")}</>}
        {i.auto && <> · opened by the probes</>}
      </p>
      {i.updates.length > 0 && (
        <ol className="mt-3 space-y-2 text-body">
          {i.updates
            .slice()
            .reverse()
            .map((u) => (
              <li key={u.ts}>
                <span className="text-body-sm text-muted-foreground">
                  {fmtDateTime(u.ts)} · {u.status.toLowerCase()}
                </span>
                {u.text && <p>{u.text}</p>}
              </li>
            ))}
        </ol>
      )}
      {i.postmortem && (
        <div className="mt-3">
          <p className="text-body-sm font-semibold text-foreground">Post-mortem</p>
          <p className="mt-1 whitespace-pre-line text-body text-muted-foreground">{i.postmortem}</p>
        </div>
      )}
    </li>
  );
}

function IncidentList({ items, labels }: { items: IncidentView[]; labels: Record<string, string> }) {
  return (
    <ul className="space-y-6">
      {items.map((i) => (
        <IncidentItem key={i.id} i={i} labels={labels} />
      ))}
    </ul>
  );
}

function StatusBlock({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mt-10 border-t border-border pt-8">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Heading level={2} size="doc-h2">
          {title}
        </Heading>
        {aside}
      </div>
      {children}
    </section>
  );
}

function MonthNav({ history, current }: { history: StatusHistory; current: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-1 text-body">
      {history.prevMonth ? (
        <Button href={`?month=${history.prevMonth}`} variant="ghost" size="sm" icon={ChevronLeft} aria-label="Previous month" title={monthLabel(history.prevMonth)}>
          Previous
        </Button>
      ) : null}
      <span className="min-w-[9rem] text-center font-medium">{monthLabel(history.month)}</span>
      {history.nextMonth ? (
        <Button href={`?month=${history.nextMonth}`} variant="ghost" size="sm" iconEnd={ChevronRight} aria-label="Next month" title={monthLabel(history.nextMonth)}>
          Next
        </Button>
      ) : null}
      {!current && (
        <Link href="?" className="ml-2 text-body-sm">
          This month
        </Link>
      )}
    </div>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────

type Search = { month?: string; subscribed?: string; unsubscribed?: string };

export default async function StatusPage(props: { searchParams: Promise<Search> }) {
  const searchParams = await props.searchParams;
  const wanted = /^\d{4}-\d{2}$/.test(searchParams.month ?? "") ? (searchParams.month as string) : null;
  const [pub, hist] = await Promise.all([
    loadJson<PublicStatus>("public", (v) => Array.isArray(v.components)),
    loadJson<StatusHistory>(wanted ? `history?month=${wanted}` : "history", (v) => Array.isArray(v.components)),
  ]);
  const data = pub.data;
  const history = hist.data;
  const overall: ComponentState = data ? (data.live ? data.overall : "unknown") : "unknown";
  const copy = OVERALL[overall];
  const currentMonth = !wanted || (history !== null && history.nextMonth === null);
  const labels: Record<string, string> = {};
  for (const c of data?.components ?? []) labels[c.probe] = c.label;
  for (const t of data?.tracked ?? []) labels[t.id] = t.label;
  const monthIncidents = history?.incidents ?? [];
  // On status.<apex> links to the main site are absolute (the middleware rewrites "/" there).
  const onApex = getStatusOrigin() === null;
  const notice =
    searchParams.subscribed === "1"
      ? { tone: "note" as const, text: "Subscription confirmed. You will hear about incidents as they open, change and resolve." }
      : searchParams.subscribed === "0"
        ? { tone: "warning" as const, text: "That confirmation link is not valid any more. Subscribe again to get a fresh one." }
        : searchParams.unsubscribed === "1"
          ? { tone: "note" as const, text: "Unsubscribed. No more incident mail will be sent to that address." }
          : searchParams.unsubscribed === "0"
            ? { tone: "warning" as const, text: "That unsubscribe link is not valid any more." }
            : null;
  const historyApi = `${getPublicApiUrl()}/api/platform-status/history`;

  return (
    <SiteShell onApex={onApex} closing={false}>
      <Container size="site" className="py-10 md:py-14">
        {notice && (
          <Callout tone={notice.tone} label={notice.tone === "note" ? "Done" : "Not valid"} className="mb-8 max-w-[45rem]">
            <p role="status">{notice.text}</p>
          </Callout>
        )}

        <header aria-live="polite">
          <p className="mb-2 text-body-sm text-muted-foreground">basefyio status</p>
          <Heading level={1} size="site-h1">
            {copy.title}
          </Heading>
          <p className="mt-3 text-prose-lg text-muted-foreground">{copy.text}</p>
          {data && (
            <p className="mt-2 text-body-sm text-muted-foreground">
              {pub.fromSnapshot ? "Last known state · " : ""}
              updated {fmtDateTime(data.generatedAt)}
              {data.vantages.length > 0 && (
                <>
                  {" "}
                  · measured every 30 seconds from {data.vantages.length} vantage point{data.vantages.length === 1 ? "" : "s"}
                </>
              )}
            </p>
          )}
          <div className="mt-6 flex flex-wrap items-start gap-3">
            <ClientMessages paths={["ui.field"]}>
              <SubscribeUpdates apiUrl={getPublicApiUrl()} />
            </ClientMessages>
            <Button
              href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Problem report: basefyio")}`}
              variant="secondary"
              icon={Mail}
            >
              Report a problem
            </Button>
          </div>
        </header>

        {!data ? (
          <p className="mt-10 border-t border-border pt-8 text-prose text-muted-foreground">
            The status data could not be loaded right now. Try again in a minute.
          </p>
        ) : (
          <>
            {data.incidents.open.length > 0 && (
              <StatusBlock title="Open incidents">
                <IncidentList items={data.incidents.open} labels={labels} />
              </StatusBlock>
            )}

            {data.maintenance.length > 0 && (
              <StatusBlock title="Scheduled maintenance">
                <IncidentList items={data.maintenance} labels={labels} />
              </StatusBlock>
            )}

            <StatusBlock
              title="System status"
              aside={
                history ? (
                  <MonthNav history={history} current={currentMonth} />
                ) : (
                  <span className="text-body-sm text-muted-foreground">last 90 days</span>
                )
              }
            >
              <ul className="border-t-[1.5px] border-foreground">
                {data.components.map((c) => (
                  <ProbeRow key={c.probe} live={c} month={history?.components.find((m) => m.probe === c.probe)} />
                ))}
              </ul>
              {data.tracked.length > 0 && (
                <>
                  <p className="mb-2 mt-6 text-body-sm text-muted-foreground">
                    Tracked through incidents: no probe runs against these, so their state is what the team reports.
                  </p>
                  <ul className="border-t border-border">
                    {data.tracked.map((t) => (
                      <TrackedRow key={t.id} t={t} />
                    ))}
                  </ul>
                </>
              )}
              <ul className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-body-sm text-muted-foreground">
                <li className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-[2px] bg-success" aria-hidden="true" /> 99.9 % or better
                </li>
                <li className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-[2px] bg-warning" aria-hidden="true" /> 99 – 99.9 %
                </li>
                <li className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-[2px] bg-danger" aria-hidden="true" /> below 99 %
                </li>
                <li className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-[2px] bg-active" aria-hidden="true" /> no measurements
                </li>
              </ul>
            </StatusBlock>

            {history && (
              <StatusBlock
                title={`${monthLabel(history.month)} in numbers`}
                aside={<span className="text-body-sm text-muted-foreground">{history.closed ? "final" : "month in progress"}</span>}
              >
                <Table
                  caption={`Availability by component, ${monthLabel(history.month)}`}
                  density="compact"
                  source={{ label: "GET /api/platform-status/history", href: historyApi }}
                  sourceDate={data.generatedAt}
                  sourceDateLabel="Read"
                >
                  <THead>
                    <Tr>
                      <Th>Component</Th>
                      <Th numeric>Availability</Th>
                      <Th>Target</Th>
                      <Th numeric>Down</Th>
                      <Th numeric>Incidents</Th>
                      <Th numeric>Worst daily p95</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {history.components.map((m) => (
                      <Tr key={m.probe}>
                        <Th scope="row">{m.label}</Th>
                        <Td numeric>{pct(m.availabilityPct)}</Td>
                        <Td>
                          <MetBadge met={m.met} targetPct={m.targetPct} />
                        </Td>
                        <Td numeric>
                          {m.downMinutes} min
                          {m.observedMinutes ? <span className="text-muted-foreground"> / {Math.round(m.observedMinutes / 60)} h observed</span> : null}
                        </Td>
                        <Td numeric>{m.incidentCount}</Td>
                        <Td numeric>{m.p95LatencyMs === null ? "—" : `${m.p95LatencyMs} ms`}</Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
              </StatusBlock>
            )}

            <StatusBlock
              title="Incident history"
              aside={history ? <span className="text-body-sm text-muted-foreground">{monthLabel(history.month)}</span> : undefined}
            >
              {monthIncidents.length === 0 ? (
                <p className="text-prose text-muted-foreground">
                  No incidents reported {history ? `in ${monthLabel(history.month)}` : "this month"}.
                </p>
              ) : (
                <IncidentList items={monthIncidents} labels={labels} />
              )}
            </StatusBlock>
          </>
        )}

        <footer className="mt-10 max-w-[45rem] space-y-2 border-t border-border pt-8 text-body-sm text-muted-foreground">
          <p>
            Measured every 30 seconds from inside the platform&apos;s network, not from the public internet; a minute
            counts as down when the majority of vantage points fail. Targets per calendar month: 99.97 % for the API,
            auth and the database endpoint; 99.9 % for the dashboard, storage and realtime. Announced maintenance is
            excluded; deploys are not. Each month is recorded when it ends and stays here.
          </p>
          <p>
            Something wrong that this page does not show? <Link href={`mailto:${SUPPORT_EMAIL}`}>Report a problem</Link>.
          </p>
        </footer>
      </Container>
    </SiteShell>
  );
}
