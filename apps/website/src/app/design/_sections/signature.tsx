import { DocLine } from "@/ui/doc-line";
import { Fact } from "@/ui/fact";
import { LimitsTable } from "@/ui/limits-table";
import { Prose } from "@/ui/prose";
import { SourceLine } from "@/ui/source-line";
import { Group, SpecimenSection } from "../_components/specimen-section";
import { SAMPLE_SOURCE, SAMPLE_WRITTEN } from "../_lib/sample";

const PLANS_ENDPOINT = "https://api.basefyio.com/api/billing/plans";

/** Free plan values as read by hand from the plans endpoint on 2026-12-14; the site will read them live. */
const SAMPLE_FACT_SOURCE = {
  label: "Sample data, not a recorded response. Copied by hand from GET /api/billing/plans",
  href: PLANS_ENDPOINT,
};

export function SignatureSection({ version }: { version: string }) {
  return (
    <SpecimenSection
      id="signature"
      title="Source line, fact, document line, limits"
      intro={
        <p>
          Four devices that say something checkable about the product. Every figure names its source; a Fact or an
          Exchange without one fails the build. The limits table ends with what the product does not include.
        </p>
      }
    >
      {() => (
        <>
          <Group title="Source line" note="Under every table, figure, response and screenshot.">
            <SourceLine source={SAMPLE_SOURCE} date={SAMPLE_WRITTEN} dateLabel="Written" />
            <SourceLine source={{ label: "GET /api/billing/plans", href: PLANS_ENDPOINT }} date="2026-12-14" dateLabel="Read" />
          </Group>

          <Group title="Fact" note="A number with its unit and a required source link.">
            <Prose>
              <p>
                The Free plan allows <Fact value={2} unit="projects" source={SAMPLE_FACT_SOURCE} />.
              </p>
            </Prose>
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
              <Fact layout="block" value={1} unit="GB" label="Database size on the Free plan" source={SAMPLE_FACT_SOURCE} date="2026-12-14" />
              <Fact
                layout="block"
                value={50000}
                unit="MAU"
                label="Monthly active users on the Free plan"
                source={SAMPLE_FACT_SOURCE}
                date="2026-12-14"
              />
            </div>
          </Group>

          <Group
            title="Document line"
            note="Under a page title. The first line carries this build's real version; the second shows the docs fields with sample values."
          >
            <DocLine
              version={{ value: version, href: "https://github.com/talyaglobal/basefyio/releases" }}
              updated={SAMPLE_WRITTEN}
              licence={{ label: "AGPL-3.0", href: "https://github.com/talyaglobal/basefyio/blob/main/LICENSE" }}
              region="eu-central (Falkenstein, Germany)"
            />
            <DocLine appliesTo="Hosted and self-hosted" since={version} updated={SAMPLE_WRITTEN} markdownHref="#signature" />
          </Group>

          <Group title="Limits table" note="Capability, limit with unit, plan, docs link. The last row lists what is not included, without commentary.">
            <LimitsTable
              caption="Free plan limits"
              source={SAMPLE_FACT_SOURCE}
              sourceDate="2026-12-14"
              rows={[
                { kind: "limit", capability: "Projects", value: 2, unit: "", plan: "Free", docsHref: "/docs/pricing-and-limits" },
                { kind: "limit", capability: "Database size", value: 1, unit: "GB", plan: "Free", docsHref: "/docs/pricing-and-limits" },
                { kind: "limit", capability: "File storage", value: 1, unit: "GB", plan: "Free", docsHref: "/docs/storage" },
                { kind: "limit", capability: "Monthly active users", value: 50000, unit: "MAU", plan: "Free", docsHref: "/docs/auth" },
                {
                  kind: "not-included",
                  items: ["edge functions", "GraphQL", "database cron", "SAML SSO", "SMS one-time codes", "WebSocket realtime"],
                },
              ]}
            />
          </Group>
        </>
      )}
    </SpecimenSection>
  );
}
