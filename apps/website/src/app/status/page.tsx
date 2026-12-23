import type { Metadata } from "next";
import { useLocale, useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { ChevronLeft, ChevronRight, Mail } from "lucide-react";
import { delivered } from "@/components/careers/api-text";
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
import { formatDate, formatDateTime, formatDay } from "@/lib/i18n/dates";
import { formatFigure, formatPercent, formatPercentRange } from "@/lib/i18n/numbers";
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
import { SubscribeUpdates, type SubscribeText } from "./subscribe-form";
import { byState, dayTitle, durationLabel, impactText, incidentStatus, knownState, updateStatus } from "./words";

const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "support@talyasmart.com";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const [{ locale, enabled }, t] = await Promise.all([getSiteLocale(), getTranslations("status.meta")]);
  const title = t("title");
  const description = t("description");
  const { canonical: url, languages, contentLocale } = pageAddresses({ url: statusUrl(), path: "/status", locale, enabled });
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: url, ...(languages ? { languages } : {}) },
    openGraph: { title, description, url, type: "website", ...(contentLocale === "en" ? {} : { locale: ogLocale(contentLocale) }) },
    twitter: { card: "summary", title, description },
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
    // No old answer passed off as current: the snapshot below says that it is one. The current month is kept warm
    // while the page has readers; a month from the address is not, since a visitor chooses it.
    { staleOnErrorMs: 0, warmMs: path.includes("?") ? 0 : 15 * 60_000 },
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

const STATE_TONE: Record<ComponentState, BadgeTone> = {
  operational: "success",
  degraded: "warning",
  down: "danger",
  unknown: "neutral",
};

function pct(v: number | null, locale: string): string {
  return v === null ? "—" : formatPercent(v.toFixed(v >= 99.99 ? 3 : 2), locale, " %");
}

function dayClass(d: DayFigure): string {
  if (d.future) return "border border-dashed border-border-strong";
  if (d.availabilityPct === null) return "bg-active";
  if (d.availabilityPct >= 99.9) return "bg-success";
  if (d.availabilityPct >= 99) return "bg-warning";
  return "bg-danger";
}

/** "November 2026" from "2026-11". */
const monthLabel = (key: string, locale: string) => formatDate(`${key}-01`, locale, "month");

// ── Pieces ─────────────────────────────────────────────────────────────────

/** Attributes for an element that holds text people wrote in the API, which is delivered in English. */
type ApiText = { lang?: "en"; dir?: "ltr" };

function StateBadge({ state: code }: { state: ComponentState }) {
  const t = useTranslations("status");
  const state = knownState(code);
  const label = byState((s) => t(`state.${s}`))[state];
  return <Badge tone={STATE_TONE[state]}>{label}</Badge>;
}

function DayBars({ days, label }: { days: DayFigure[]; label: string }) {
  const t = useTranslations("status");
  const locale = useLocale();
  return (
    <div className="mt-3 flex h-5 gap-[2px]" role="img" aria-label={t("days.chart", { component: label })}>
      {days.map((d) => (
        <span key={d.day} className={`min-w-0 flex-1 rounded-[2px] ${dayClass(d)}`} title={dayTitle(d, t, locale)} />
      ))}
    </div>
  );
}

function CoversList({ items, noun, apiText }: { items: string[]; noun: "checks" | "areas"; apiText: ApiText }) {
  const t = useTranslations("status.component");
  if (items.length === 0) return null;
  return (
    <details className="group inline-block">
      <summary className="cursor-pointer list-none text-body-sm text-muted-foreground hover:text-foreground">
        {t(noun, { count: items.length })} <span aria-hidden="true">›</span>
      </summary>
      <ul className="mt-1 space-y-0.5 text-body-sm text-muted-foreground">
        {items.map((c) => (
          <li key={c} className="flex gap-2">
            <span aria-hidden="true">·</span>
            <span {...apiText}>{c}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function MetBadge({ met, targetPct }: { met: boolean | null; targetPct: number }) {
  const t = useTranslations("status.component");
  const target = formatFigure(targetPct, useLocale());
  if (met === null) return <span className="text-body-sm text-muted-foreground">{t("target", { target })}</span>;
  return met ? <Badge tone="success">{t("met", { target })}</Badge> : <Badge tone="danger">{t("missed", { target })}</Badge>;
}

function ProbeRow({ live, month, apiText }: { live: ComponentStatus; month: MonthComponent | undefined; apiText: ApiText }) {
  const t = useTranslations("status.component");
  const locale = useLocale();
  const days = month?.days ?? live.days;
  const availability = month ? month.availabilityPct : live.month.availabilityPct;
  return (
    <li className="border-b border-border py-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-prose font-medium" {...apiText}>{live.label}</span>
          <StateBadge state={live.state} />
          <CoversList items={live.covers} noun="checks" apiText={apiText} />
        </div>
        <span className="text-prose font-medium tabular-nums">{pct(availability, locale)}</span>
      </div>
      <DayBars days={days} label={live.label} />
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-body-sm text-muted-foreground">
        <span>{days[0] && formatDay(days[0].day, locale)}</span>
        <span className="flex flex-wrap items-center gap-x-3">
          {month && <MetBadge met={month.met} targetPct={month.targetPct} />}
          <span>{t("last90", { availability: pct(live.last90d.availabilityPct, locale) })}</span>
          {live.latencyMs !== null && <span>{formatFigure(live.latencyMs, locale)} ms</span>}
        </span>
        <span>{days.length > 0 && formatDay(days[days.length - 1].day, locale)}</span>
      </div>
    </li>
  );
}

function TrackedRow({ t, apiText }: { t: TrackedComponent; apiText: ApiText }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border py-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-prose font-medium" {...apiText}>{t.label}</span>
        <CoversList items={t.covers} noun="areas" apiText={apiText} />
      </div>
      <StateBadge state={t.state} />
    </li>
  );
}

function IncidentItem({ i, labels, apiText }: { i: IncidentView; labels: Record<string, string>; apiText: ApiText }) {
  const t = useTranslations("status");
  const locale = useLocale();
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
        <Heading level={3} size="doc-h3" {...apiText}>
          {i.title}
        </Heading>
        <Badge>
          {i.excludedFromSlo ? t("incident.maintenance") : incidentStatus(i.status, t)}
          {i.impact !== "NONE" && !i.excludedFromSlo && <> · {impactText(i.impact, t)}</>}
        </Badge>
      </div>
      <p className="mt-1 text-body-sm text-muted-foreground">
        {formatDateTime(i.startedAt, locale)}
        {i.resolvedAt ? <> → {formatDateTime(i.resolvedAt, locale)} · {durationLabel(i.startedAt, i.resolvedAt, t, locale)}</> : <> · {t("incident.ongoing", { duration: durationLabel(i.startedAt, null, t, locale) })}</>}
        {i.components.length > 0 && <> · {delivered(i.components.map((c) => labels[c] ?? c).join(", "), apiText)}</>}
        {i.auto && <> · {t("incident.auto")}</>}
      </p>
      {i.updates.length > 0 && (
        <ol className="mt-3 space-y-2 text-body">
          {i.updates
            .slice()
            .reverse()
            .map((u) => (
              <li key={u.ts}>
                <span className="text-body-sm text-muted-foreground">
                  {formatDateTime(u.ts, locale)} · {updateStatus(u.status, t)}
                </span>
                {u.text && <p {...apiText}>{u.text}</p>}
              </li>
            ))}
        </ol>
      )}
      {i.postmortem && (
        <div className="mt-3">
          <p className="text-body-sm font-semibold text-foreground">{t("incident.postmortem")}</p>
          <p className="mt-1 whitespace-pre-line text-body text-muted-foreground" {...apiText}>
            {i.postmortem}
          </p>
        </div>
      )}
    </li>
  );
}

function IncidentList({ items, labels, apiText }: { items: IncidentView[]; labels: Record<string, string>; apiText: ApiText }) {
  return (
    <ul className="space-y-6">
      {items.map((i) => (
        <IncidentItem key={i.id} i={i} labels={labels} apiText={apiText} />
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
  const t = useTranslations("status.month");
  const locale = useLocale();
  return (
    <div className="flex flex-wrap items-center gap-1 text-body">
      {history.prevMonth ? (
        <Button href={`?month=${history.prevMonth}`} variant="ghost" size="sm" icon={ChevronLeft} aria-label={t("previousLabel")} title={monthLabel(history.prevMonth, locale)}>
          {t("previous")}
        </Button>
      ) : null}
      <span className="min-w-[9rem] text-center font-medium">{monthLabel(history.month, locale)}</span>
      {history.nextMonth ? (
        <Button href={`?month=${history.nextMonth}`} variant="ghost" size="sm" iconEnd={ChevronRight} aria-label={t("nextLabel")} title={monthLabel(history.nextMonth, locale)}>
          {t("next")}
        </Button>
      ) : null}
      {!current && (
        <Link href="?" className="ml-2 text-body-sm">
          {t("current")}
        </Link>
      )}
    </div>
  );
}

/** The words of the subscribe form, which runs in the browser and takes them as props. */
async function subscribeText(): Promise<SubscribeText> {
  const [t, field] = await Promise.all([getTranslations("status.subscribe"), getTranslations("ui.field")]);
  return {
    button: t("button"),
    formLabel: t("formLabel"),
    title: t("title"),
    intro: t("intro"),
    email: t("email"),
    required: field("required"),
    sending: t("sending"),
    send: t("send"),
    close: t("close"),
    failed: t("failed"),
    already: t("already"),
    check: t("check"),
    unreachable: t("unreachable"),
  };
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
  const overall: ComponentState = data?.live ? knownState(data.overall) : "unknown";
  const [t, { locale }] = await Promise.all([getTranslations("status"), getSiteLocale()]);
  const copy = byState((s) => ({ title: t(`overall.${s}.title`), text: t(`overall.${s}.text`) }))[overall];
  const apiText: ApiText = locale === "en" ? {} : { lang: "en", dir: "ltr" };
  const currentMonth = !wanted || (history !== null && history.nextMonth === null);
  const labels: Record<string, string> = {};
  for (const c of data?.components ?? []) labels[c.probe] = c.label;
  for (const t of data?.tracked ?? []) labels[t.id] = t.label;
  const monthIncidents = history?.incidents ?? [];
  // On status.<apex> links to the main site are absolute (the middleware rewrites "/" there).
  const onApex = getStatusOrigin() === null;
  const notice =
    searchParams.subscribed === "1"
      ? { tone: "note" as const, text: t("notice.confirmed") }
      : searchParams.subscribed === "0"
        ? { tone: "warning" as const, text: t("notice.confirmInvalid") }
        : searchParams.unsubscribed === "1"
          ? { tone: "note" as const, text: t("notice.unsubscribed") }
          : searchParams.unsubscribed === "0"
            ? { tone: "warning" as const, text: t("notice.unsubscribeInvalid") }
            : null;
  const historyApi = `${getPublicApiUrl()}/api/platform-status/history`;

  return (
    <SiteShell onApex={onApex} closing={false}>
      <Container size="site" className="py-10 md:py-14">
        {notice && (
          <Callout tone={notice.tone} label={notice.tone === "note" ? t("notice.done") : t("notice.invalid")} className="mb-8 max-w-[45rem]">
            <p role="status">{notice.text}</p>
          </Callout>
        )}

        <header aria-live="polite">
          <p className="mb-2 text-body-sm text-muted-foreground">{t("header.eyebrow")}</p>
          <Heading level={1} size="site-h1">
            {copy.title}
          </Heading>
          <p className="mt-3 text-prose-lg text-muted-foreground">{copy.text}</p>
          {data && (
            <p className="mt-2 text-body-sm text-muted-foreground">
              {pub.fromSnapshot ? <>{t("header.lastKnown")} · </> : ""}
              {t("header.updated", { time: formatDateTime(data.generatedAt, locale) })}
              {data.vantages.length > 0 && (
                <>
                  {" "}
                  · {t("header.measured", { count: data.vantages.length })}
                </>
              )}
            </p>
          )}
          <div className="mt-6 flex flex-wrap items-start gap-3">
            <SubscribeUpdates apiUrl={getPublicApiUrl()} text={await subscribeText()} />
            <Button
              href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Problem report: basefyio")}`}
              variant="secondary"
              icon={Mail}
            >
              {t("header.report")}
            </Button>
          </div>
        </header>

        {!data ? (
          <p className="mt-10 border-t border-border pt-8 text-prose text-muted-foreground">
            {t("unavailable")}
          </p>
        ) : (
          <>
            {data.incidents.open.length > 0 && (
              <StatusBlock title={t("sections.open")}>
                <IncidentList items={data.incidents.open} labels={labels} apiText={apiText} />
              </StatusBlock>
            )}

            {data.maintenance.length > 0 && (
              <StatusBlock title={t("sections.maintenance")}>
                <IncidentList items={data.maintenance} labels={labels} apiText={apiText} />
              </StatusBlock>
            )}

            <StatusBlock
              title={t("sections.system")}
              aside={
                history ? (
                  <MonthNav history={history} current={currentMonth} />
                ) : (
                  <span className="text-body-sm text-muted-foreground">{t("system.last90")}</span>
                )
              }
            >
              <ul className="border-t-[1.5px] border-foreground">
                {data.components.map((c) => (
                  <ProbeRow key={c.probe} live={c} month={history?.components.find((m) => m.probe === c.probe)} apiText={apiText} />
                ))}
              </ul>
              {data.tracked.length > 0 && (
                <>
                  <p className="mb-2 mt-6 text-body-sm text-muted-foreground">
                    {t("system.tracked")}
                  </p>
                  <ul className="border-t border-border">
                    {data.tracked.map((t) => (
                      <TrackedRow key={t.id} t={t} apiText={apiText} />
                    ))}
                  </ul>
                </>
              )}
              <ul className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-body-sm text-muted-foreground">
                <li className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-[2px] bg-success" aria-hidden="true" /> {t("legend.good")}
                </li>
                <li className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-[2px] bg-warning" aria-hidden="true" /> {formatPercentRange(99, 99.9, locale)}
                </li>
                <li className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-[2px] bg-danger" aria-hidden="true" /> {t("legend.bad")}
                </li>
                <li className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-[2px] bg-active" aria-hidden="true" /> {t("legend.none")}
                </li>
              </ul>
            </StatusBlock>

            {history && (
              <StatusBlock
                title={t("numbers.title", { month: monthLabel(history.month, locale) })}
                aside={<span className="text-body-sm text-muted-foreground">{history.closed ? t("numbers.final") : t("numbers.inProgress")}</span>}
              >
                <Table
                  caption={t("numbers.caption", { month: monthLabel(history.month, locale) })}
                  density="compact"
                  // i18n-lint-disable-next-line -- an endpoint, not text
                  source={{ label: "GET /api/platform-status/history", href: historyApi }}
                  sourceDate={data.generatedAt}
                  sourceDateLabel="Read"
                >
                  <THead>
                    <Tr>
                      <Th>{t("numbers.component")}</Th>
                      <Th numeric>{t("numbers.availability")}</Th>
                      <Th>{t("numbers.target")}</Th>
                      <Th numeric>{t("numbers.down")}</Th>
                      <Th numeric>{t("numbers.incidents")}</Th>
                      <Th numeric>{t("numbers.p95")}</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {history.components.map((m) => (
                      <Tr key={m.probe}>
                        <Th scope="row" {...apiText}>{m.label}</Th>
                        <Td numeric>{pct(m.availabilityPct, locale)}</Td>
                        <Td>
                          <MetBadge met={m.met} targetPct={m.targetPct} />
                        </Td>
                        <Td numeric>
                          {t("numbers.downMinutes", { minutes: formatFigure(m.downMinutes, locale) })}
                          {m.observedMinutes ? <span className="text-muted-foreground"> {t("numbers.observedHours", { hours: formatFigure(Math.round(m.observedMinutes / 60), locale) })}</span> : null}
                        </Td>
                        <Td numeric>{formatFigure(m.incidentCount, locale)}</Td>
                        <Td numeric>{m.p95LatencyMs === null ? "—" : `${formatFigure(m.p95LatencyMs, locale)} ms`}</Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
              </StatusBlock>
            )}

            <StatusBlock
              title={t("sections.history")}
              aside={history ? <span className="text-body-sm text-muted-foreground">{monthLabel(history.month, locale)}</span> : undefined}
            >
              {monthIncidents.length === 0 ? (
                <p className="text-prose text-muted-foreground">
                  {history ? t("history.noneIn", { month: monthLabel(history.month, locale) }) : t("history.noneThisMonth")}
                </p>
              ) : (
                <IncidentList items={monthIncidents} labels={labels} apiText={apiText} />
              )}
            </StatusBlock>
          </>
        )}

        <footer className="mt-10 max-w-[45rem] space-y-2 border-t border-border pt-8 text-body-sm text-muted-foreground">
          <p>{t("footer.method")}</p>
          <p>{t.rich("footer.wrong", { link: (words) => <Link href={`mailto:${SUPPORT_EMAIL}`}>{words}</Link> })}</p>
        </footer>
      </Container>
    </SiteShell>
  );
}
