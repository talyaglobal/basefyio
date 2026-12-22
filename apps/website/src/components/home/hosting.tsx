import { ArrowUpRight } from "lucide-react";
import { externalLinkProps } from "@/lib/external-link";
import { GITHUB_URL } from "@/components/site/nav";
import { docsUrl, statusUrl } from "@/lib/public-hosts";
import type { PublicStatus } from "@/lib/status-types";
import { CodeBlock } from "@/ui/code-block";
import { Container } from "@/ui/container";
import { CopyButton } from "@/ui/copy-button";
import { Glyph, GithubMark } from "@/ui/glyph";
import { InlineCode } from "@/ui/inline-code";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { SectionHeading } from "@/ui/section-heading";
import { isoDay } from "@/ui/source-line";
import { Window } from "@/ui/window";

export interface HostingProps {
  status: PublicStatus | null;
  /** Latest versions on npm, or null where the registry did not answer. */
  npm: { js: string | null; cli: string | null };
}

const SELF_HOST = "git clone https://github.com/talyaglobal/basefyio.git\ncd basefyio\nscripts/install.sh";

function pct(n: number | null): string {
  return n === null ? "No data" : `${n}%`;
}

/** The first day in the window with a measurement: history starts later than 90 days ago. */
function firstMeasuredDay(status: PublicStatus): string | null {
  const days = status.components[0]?.days ?? [];
  return days.find((d) => d.availabilityPct !== null && !d.future)?.day ?? null;
}

/**
 * Block 5: the two ways to run it. Hosted: the region and the availability measured over the last
 * 90 days, as a plain list of what the status API returns (values printed as they are, no icons).
 * Self-hosted: the install command, its requirements and the licence. Under both, the clients
 * and where they are published, with the live npm versions. Each part that depends on an
 * endpoint becomes one sentence when the endpoint does not answer.
 */
export function Hosting({ status, npm }: HostingProps) {
  const since = status ? firstMeasuredDay(status) : null;
  const internalOnly = status ? status.vantages.length > 0 && status.vantages.every((v) => v === "internal") : false;

  const clients = [
    {
      name: "JavaScript",
      pkg: "basefyio-js",
      where: (
        <>
          <Link href="https://www.npmjs.com/package/basefyio-js">npm</Link>
          {npm.js ? <span className="tabular-nums text-muted-foreground"> {npm.js}</span> : null}
        </>
      ),
    },
    {
      name: "CLI",
      pkg: "basefyio-cli",
      where: (
        <>
          <Link href="https://www.npmjs.com/package/basefyio-cli">npm</Link>
          {npm.cli ? <span className="tabular-nums text-muted-foreground"> {npm.cli}</span> : null}
        </>
      ),
    },
    {
      name: "MCP server",
      pkg: "POST /api/mcp",
      where: (
        <>
          Part of the platform API. <Link href={docsUrl("/docs/mcp")}>Docs</Link>
        </>
      ),
    },
    {
      name: "Dart / Flutter",
      pkg: "basefyio",
      where: <Link href="https://pub.dev/packages/basefyio">pub.dev</Link>,
    },
    {
      name: "Kotlin",
      pkg: "com.basefyio:basefyio-kotlin",
      where: <Link href="https://central.sonatype.com/artifact/com.basefyio/basefyio-kotlin">Maven Central</Link>,
    },
    { name: "Python, Go, Swift", pkg: null, where: <>In the repository, not published to a registry yet.</> },
  ];

  return (
    <Section id="operations" spacing="spacious" className="pt-20 md:pt-32" rule={false} aria-labelledby="hosting-title" data-home-section="hosting">
      <Container className="flex flex-col gap-12">
        <SectionHeading id="hosting-title" title="Hosted by us, or on your own servers" />

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Hosted */}
          <div className="flex min-w-0 flex-col rounded-lg border border-border bg-background shadow-soft-sm">
            <div className="flex flex-col gap-2 border-b border-border p-5 md:p-6">
              <div className="flex items-center gap-2.5">
                <Glyph name="status" size={20} className="text-brand-text" />
                <h3 className="text-title-sm text-foreground">Hosted</h3>
              </div>
            </div>
            <div className="flex flex-1 flex-col gap-4 p-5 md:p-6">
              {status ? (
                <>
                  <div className="flex items-baseline justify-between gap-4">
                    <h4 className="text-body font-medium text-foreground">Availability, last 90 days</h4>
                    <a
                      href={statusUrl()}
                      className="inline-flex items-center gap-1 text-body-sm text-muted-foreground decoration-1 underline-offset-[3px] hover:text-foreground hover:underline"
                    >
                      Live status
                      <ArrowUpRight aria-hidden="true" size={14} strokeWidth={1.75} />
                    </a>
                  </div>
                  <dl className="flex flex-col divide-y divide-border border-y border-border">
                    {status.components.map((c) => (
                      <div key={c.probe} className="flex h-10 items-center justify-between gap-4 text-body">
                        <dt className="text-foreground">{c.label}</dt>
                        <dd className="flex items-baseline gap-3 tabular-nums">
                          <span className="font-medium text-foreground">{pct(c.last90d.availabilityPct)}</span>
                          <span className="hidden w-24 text-right text-body-sm text-faint sm:inline">target {pct(c.targetPct)}</span>
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <p className="text-body-sm text-muted-foreground">
                    {since ? `Recorded since ${isoDay(since)}. ` : null}
                    {internalOnly ? "Probes run every 30 seconds from inside the platform's network. " : null}
                    Targets are not a contractual SLA.
                  </p>
                </>
              ) : (
                <p className="text-prose text-foreground">
                  The availability figures are not available right now. See the <Link href={statusUrl()}>status page</Link>.
                </p>
              )}
            </div>
          </div>

          {/* Self-hosted */}
          <div className="flex min-w-0 flex-col rounded-lg border border-border bg-background shadow-soft-sm">
            <div className="flex flex-col gap-2 border-b border-border p-5 md:p-6">
              <div className="flex items-center gap-2.5">
                <Glyph name="self-hosting" size={20} className="text-brand-text" />
                <h3 className="text-title-sm text-foreground">Self-hosted</h3>
              </div>
              <p className="text-body text-muted-foreground">Run the same code on your own servers.</p>
            </div>
            <div className="flex flex-1 flex-col gap-4 p-5 md:p-6">
              <Window
                tone="terminal"
                title="Install on your server"
                toolbar={<CopyButton text={SELF_HOST} subject="install command" />}
                flat
              >
                <CodeBlock code={SELF_HOST} lang="bash" bare frame={false} />
              </Window>
              <dl className="flex flex-col divide-y divide-border border-y border-border">
                {[
                  { term: "Needs", value: "Docker Engine with Compose 2.24 or newer, git and bash 4 or newer" },
                  { term: "Server and dashboard", value: "AGPL-3.0-or-later" },
                  { term: "SDK, CLI and other clients", value: "MIT" },
                ].map((row) => (
                  <div key={row.term} className="flex flex-col gap-0.5 py-2.5 text-body sm:grid sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-4">
                    <dt className="text-foreground">{row.term}</dt>
                    <dd className="text-muted-foreground">{row.value}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-auto flex flex-wrap items-center gap-x-5 gap-y-2 pt-1 text-body">
                <Link href={docsUrl("/docs/self-hosting")} variant="quiet">Self-hosting docs</Link>
                <a
                  href={GITHUB_URL}
                  {...externalLinkProps(GITHUB_URL)}
                  className="inline-flex items-center gap-1.5 text-muted-foreground decoration-1 underline-offset-[3px] hover:text-foreground hover:underline"
                >
                  <GithubMark size={16} />
                  github.com/talyaglobal/basefyio
                </a>
              </div>
            </div>
          </div>
        </div>

        {/* Clients */}
        <div className="flex flex-col gap-4">
          <div className="flex items-baseline justify-between gap-4">
            <h3 className="text-title-sm text-foreground">Clients</h3>
            <Link href={docsUrl("/docs/sdk")} variant="quiet" className="text-body-sm">
              SDK docs
            </Link>
          </div>
          <ul className="grid grid-cols-1 border-t border-border md:grid-cols-2 md:gap-x-10">
            {clients.map((c) => (
              <li key={c.name} className="flex flex-col gap-1 border-b border-border py-3 sm:flex-row sm:items-center sm:gap-4">
                <span className="text-body font-medium text-foreground sm:w-44 sm:shrink-0">{c.name}</span>
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-body-sm text-muted-foreground">
                  {c.pkg ? <InlineCode className="whitespace-nowrap">{c.pkg}</InlineCode> : null}
                  <span>{c.where}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </Container>
    </Section>
  );
}
