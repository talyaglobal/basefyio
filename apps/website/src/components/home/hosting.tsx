import { useTranslations } from "next-intl";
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
import { StatusPill } from "@/ui/status-pill";
import { Window } from "@/ui/window";
import { serviceState } from "./hero";

export interface HostingProps {
  status: PublicStatus | null;
  /** Latest versions on npm, or null where the registry did not answer. */
  npm: { js: string | null; cli: string | null };
}

const SELF_HOST = "git clone https://github.com/talyaglobal/basefyio.git\ncd basefyio\nscripts/install.sh";

/**
 * Block 5: the two ways to run it. Hosted: what we take care of, with the live state and a
 * link to the status page, where the measured figures are.
 * Self-hosted: the install command, its requirements and the licence. Under both, the clients
 * and where they are published, with the live npm versions. Each part that depends on an
 * endpoint becomes one sentence when the endpoint does not answer.
 */
export function Hosting({ status, npm }: HostingProps) {
  const t = useTranslations("home.hosting");
  const live = serviceState(status, useTranslations("home.status"));

  const clients = [
    {
      name: "JavaScript",
      pkg: "basefyio-js",
      where: (
        <>
          {/* i18n-lint-disable-next-line -- name of the package registry */}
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
          {/* i18n-lint-disable-next-line -- name of the package registry */}
          <Link href="https://www.npmjs.com/package/basefyio-cli">npm</Link>
          {npm.cli ? <span className="tabular-nums text-muted-foreground"> {npm.cli}</span> : null}
        </>
      ),
    },
    {
      name: t("clients.mcp"),
      pkg: "POST /api/mcp",
      where: (
        <>
          {t.rich("clients.platformApi", { link: (words) => <Link href={docsUrl("/docs/mcp")}>{words}</Link> })}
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
      // i18n-lint-disable-next-line -- name of the package registry
      where: <Link href="https://central.sonatype.com/artifact/com.basefyio/basefyio-kotlin">Maven Central</Link>,
    },
    { name: "Python, Go, Swift", pkg: null, where: <>{t("clients.unpublished")}</> },
  ];

  return (
    <Section id="operations" spacing="spacious" className="pt-20 md:pt-32" rule={false} aria-labelledby="hosting-title" data-home-section="hosting">
      <Container className="flex flex-col gap-12">
        <SectionHeading id="hosting-title" title={t("title")} />

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Hosted */}
          <div className="flex min-w-0 flex-col rounded-lg border border-border bg-background shadow-soft-sm">
            <div className="flex flex-col gap-2 border-b border-border p-5 md:p-6">
              <div className="flex items-center gap-2.5">
                <Glyph name="status" size={20} className="text-brand-text" />
                <h3 className="text-title-sm text-foreground">{t("hosted.title")}</h3>
              </div>
              <p className="text-body text-muted-foreground">{t("hosted.text")}</p>
            </div>
            <div className="flex flex-1 flex-col gap-4 p-5 md:p-6">
              <dl className="flex flex-col divide-y divide-border border-y border-border">
                {[
                  { term: t("hosted.start"), value: t("hosted.startValue") },
                  { term: t("hosted.backups"), value: t("hosted.backupsValue") },
                  { term: t("hosted.bill"), value: t("hosted.billValue") },
                ].map((row) => (
                  <div key={row.term} className="flex flex-col gap-0.5 py-2.5 text-body sm:grid sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-4">
                    <dt className="text-foreground">{row.term}</dt>
                    <dd className="text-muted-foreground">{row.value}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-auto flex flex-wrap items-center gap-x-5 gap-y-2 pt-1 text-body">
                <StatusPill state={live.state} label={live.label} href={statusUrl()} />
                <Link href={statusUrl()} variant="quiet">{t("hosted.statusLink")}</Link>
              </div>
            </div>
          </div>

          {/* Self-hosted */}
          <div className="flex min-w-0 flex-col rounded-lg border border-border bg-background shadow-soft-sm">
            <div className="flex flex-col gap-2 border-b border-border p-5 md:p-6">
              <div className="flex items-center gap-2.5">
                <Glyph name="self-hosting" size={20} className="text-brand-text" />
                <h3 className="text-title-sm text-foreground">{t("selfHosted.title")}</h3>
              </div>
              <p className="text-body text-muted-foreground">{t("selfHosted.text")}</p>
            </div>
            <div className="flex flex-1 flex-col gap-4 p-5 md:p-6">
              <Window
                tone="terminal"
                // The strip has room for two lines; a long title uses them instead of being cut.
                title={<span className="whitespace-normal">{t("selfHosted.install")}</span>}
                toolbar={<CopyButton text={SELF_HOST} subject={t("selfHosted.copySubject")} />}
                flat
              >
                <CodeBlock code={SELF_HOST} lang="bash" bare frame={false} />
              </Window>
              <dl className="flex flex-col divide-y divide-border border-y border-border">
                {[
                  { term: t("selfHosted.needs"), value: t("selfHosted.needsValue") },
                  { term: t("selfHosted.server"), value: "AGPL-3.0-or-later" },
                  { term: t("selfHosted.clients"), value: "MIT" },
                ].map((row) => (
                  <div key={row.term} className="flex flex-col gap-0.5 py-2.5 text-body sm:grid sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-4">
                    <dt className="text-foreground">{row.term}</dt>
                    <dd className="text-muted-foreground">{row.value}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-auto flex flex-wrap items-center gap-x-5 gap-y-2 pt-1 text-body">
                <Link href={docsUrl("/docs/self-hosting")} variant="quiet">{t("selfHosted.docs")}</Link>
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
            <h3 className="text-title-sm text-foreground">{t("clients.title")}</h3>
            <Link href={docsUrl("/docs/sdk")} variant="quiet" className="text-body-sm">
              {t("clients.sdkDocs")}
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
