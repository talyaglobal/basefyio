import type { Metadata } from "next";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { SiteShell } from "@/components/site-shell";
import { PageHeader, Measure } from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { bodyLanguage } from "@/lib/i18n/server";
import { SUBPROCESSORS, SUBPROCESSORS_UPDATED } from "@/lib/subprocessors";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";

const TITLE = "Sub-processors";
const DESCRIPTION =
  "The service providers that process personal data on behalf of basefyio: what each one does and what data it receives.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({ path: "/subprocessors", title: TITLE, description: DESCRIPTION });
}

export default async function SubprocessorsPage() {
  const body = await bodyLanguage("/subprocessors");
  return (
    <SiteShell>
      <Container {...body} className="py-10 md:py-14">
        <EnglishOnlyNotice className="mb-6" />
        <PageHeader title={TITLE} meta={`Last updated: ${SUBPROCESSORS_UPDATED}`} />

        <Measure className="max-w-none">
          <Prose className="max-w-[45rem]">
            <p>
              These providers process personal data for basefyio, operated by Talya Smart, to deliver
              the Service. They are named in the <Link href="/privacy">Privacy Policy</Link> and the{" "}
              <Link href="/kvkk">KVKK notice</Link>. A provider marked as conditional receives data only
              in the case described.
            </p>
          </Prose>
          <div className="mt-8">
            <Table caption="Providers that process personal data for basefyio" density="prose">
              <THead>
                <Tr>
                  <Th>Provider</Th>
                  <Th>Purpose</Th>
                  <Th>Data</Th>
                </Tr>
              </THead>
              <TBody>
                {SUBPROCESSORS.map((p) => (
                  <Tr key={p.name}>
                    <Th scope="row" className="whitespace-nowrap">
                      {p.name}
                    </Th>
                    <Td>{p.purpose}</Td>
                    <Td className="text-muted-foreground">
                      {p.data}
                      {p.condition ? ` (${p.condition}.)` : null}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </div>
          <Prose className="mt-8 max-w-[45rem]">
            <p>
              Questions: <a href="mailto:support@talyasmart.com">support@talyasmart.com</a>.
            </p>
          </Prose>
        </Measure>
      </Container>
    </SiteShell>
  );
}
