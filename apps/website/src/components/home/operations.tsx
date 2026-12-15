import { GITHUB_URL } from "@/components/site/nav";
import { docsUrl, statusUrl } from "@/lib/public-hosts";
import type { ChangelogReading } from "@/lib/platform-data";
import type { PublicStatus } from "@/lib/status-types";
import { CodeBlock } from "@/ui/code-block";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { InlineCode } from "@/ui/inline-code";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { isoDay } from "@/ui/source-line";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";

export interface OperationsProps {
  status: PublicStatus | null;
  changelog: ChangelogReading | null;
  changelogUrl: string;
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
 * Block 5: how the service is run. Availability over 90 days from the status API (below-target
 * values are printed as they are), the last five releases from the changelog, the client
 * packages and where they are published, the self-hosting command, and the source.
 * Each part that depends on an endpoint becomes one sentence when the endpoint does not answer.
 */
export function Operations({ status, changelog, changelogUrl, npm }: OperationsProps) {
  const since = status ? firstMeasuredDay(status) : null;
  const internalOnly = status ? status.vantages.length > 0 && status.vantages.every((v) => v === "internal") : false;
  const releases = changelog?.entries.filter((e) => e.version).slice(0, 5) ?? [];

  return (
    <Section id="operations">
      <Container className="flex flex-col gap-10">
        <Heading level={2} size="site-h2">
          How it is run
        </Heading>

        <div className="grid grid-cols-1 gap-12 lg:grid-cols-2 lg:gap-10">
          <div className="flex min-w-0 flex-col gap-3">
            <Heading level={3} size="title">
              Availability, last 90 days
            </Heading>
            {status ? (
              <>
                <Table
                  caption="Measured availability against the monthly target"
                  source={{ label: "GET /api/platform-status/public", href: statusUrl() }}
                  sourceDate={status.generatedAt}
                >
                  <THead>
                    <Tr>
                      <Th>Component</Th>
                      <Th numeric>Measured</Th>
                      <Th numeric>Target</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {status.components.map((c) => (
                      <Tr key={c.probe}>
                        <Th scope="row">{c.label}</Th>
                        <Td numeric>{pct(c.last90d.availabilityPct)}</Td>
                        <Td numeric>{pct(c.targetPct)}</Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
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

          <div className="flex min-w-0 flex-col gap-3">
            <Heading level={3} size="title">
              Recent releases
            </Heading>
            {releases.length > 0 ? (
              <Table
                caption="The last five releases"
                source={{ label: "Changelog", href: changelogUrl }}
                sourceDate={changelog?.readAt}
              >
                <THead>
                  <Tr>
                    <Th>Date</Th>
                    <Th>Version</Th>
                    <Th>What changed</Th>
                  </Tr>
                </THead>
                <TBody>
                  {releases.map((r) => (
                    <Tr key={r.slug}>
                      <Td className="whitespace-nowrap tabular-nums">{isoDay(r.date)}</Td>
                      <Td className="whitespace-nowrap">
                        <Link href={`${changelogUrl}/${r.slug}`}>{r.version}</Link>
                      </Td>
                      <Td>{r.title}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            ) : (
              <p className="text-prose text-foreground">
                The release list is not available right now. See the <Link href={changelogUrl}>changelog</Link>.
              </p>
            )}
          </div>

          <div className="flex min-w-0 flex-col gap-3">
            <Heading level={3} size="title">
              Clients
            </Heading>
            <Table
              caption="Client libraries and where they are published"
              source={{ label: "SDK docs", href: docsUrl("/docs/sdk") }}
            >
              <THead>
                <Tr>
                  <Th>Client</Th>
                  <Th>Package</Th>
                  <Th>Published</Th>
                </Tr>
              </THead>
              <TBody>
                <Tr>
                  <Th scope="row">JavaScript</Th>
                  <Td>
                    <InlineCode className="whitespace-nowrap">basefyio-js</InlineCode>
                  </Td>
                  <Td>
                    <Link href="https://www.npmjs.com/package/basefyio-js">npm</Link>
                    {npm.js ? `, ${npm.js}` : null}
                  </Td>
                </Tr>
                <Tr>
                  <Th scope="row">CLI</Th>
                  <Td>
                    <InlineCode className="whitespace-nowrap">basefyio-cli</InlineCode>
                  </Td>
                  <Td>
                    <Link href="https://www.npmjs.com/package/basefyio-cli">npm</Link>
                    {npm.cli ? `, ${npm.cli}` : null}
                  </Td>
                </Tr>
                <Tr>
                  <Th scope="row">MCP server</Th>
                  <Td>
                    <InlineCode className="whitespace-nowrap">POST /api/mcp</InlineCode>
                  </Td>
                  <Td>
                    Part of the platform API. <Link href={docsUrl("/docs/mcp")}>Docs</Link>
                  </Td>
                </Tr>
                <Tr>
                  <Th scope="row">Python, Go, Dart, Swift</Th>
                  <Td>In the repository</Td>
                  <Td>Not published to a registry yet.</Td>
                </Tr>
              </TBody>
            </Table>
          </div>

          <div className="flex min-w-0 flex-col gap-3">
            <Heading level={3} size="title">
              Run it yourself
            </Heading>
            <CodeBlock code={SELF_HOST} lang="bash" title="Install on your server" />
            <p className="text-prose text-foreground">
              Needs Docker Engine with Compose 2.24 or newer, git and bash 4 or newer.{" "}
              <Link href={docsUrl("/docs/self-hosting")}>Self-hosting docs</Link>
            </p>
            <Heading level={3} size="title" className="pt-4">
              Source
            </Heading>
            <p className="text-prose text-foreground">
              The server and the dashboard are AGPL-3.0-or-later; the JavaScript SDK, the CLI and the other
              client packages are MIT. <Link href={GITHUB_URL}>github.com/talyaglobal/basefyio</Link>
            </p>
          </div>
        </div>
      </Container>
    </Section>
  );
}
