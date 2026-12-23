import type { Metadata } from "next";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { SiteShell } from "@/components/site-shell";
import { buildMetadata } from "@/lib/seo/metadata";
import { bodyLanguage } from "@/lib/i18n/server";
import { CompanyBlock } from "@/components/page/company-block";
import { PageHeader, Measure } from "@/components/page/parts";
import { Container } from "@/ui/container";
import { Prose } from "@/ui/prose";

const TITLE = "Terms of Service";
const DESCRIPTION =
  "The terms that govern your use of basefyio — accounts, acceptable use, billing, liability, and termination.";
const UPDATED = "December 17, 2026";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({ path: "/terms", title: TITLE, description: DESCRIPTION });
}

export default async function TermsPage() {
  const body = await bodyLanguage("/terms");
  return (
    <SiteShell>
      <Container {...body} className="py-10 md:py-14">
        <EnglishOnlyNotice className="mb-6" />
        <PageHeader title={TITLE} meta={`Last updated: ${UPDATED}`} />

        <Measure>
        <Prose>
          <p>
            These Terms of Service (&quot;Terms&quot;) govern your access to and use of basefyio
            (the &quot;Service&quot;), operated by Talya Smart. By creating an account or using the
            Service, you agree to these Terms.
          </p>
          <CompanyBlock />

          <h2>1. Accounts</h2>
          <p>
            You must provide accurate information and are responsible for safeguarding your
            credentials and for all activity under your account. You must be at least 16
            years old to use the Service.
          </p>

          <h2>2. Acceptable use</h2>
          <ul>
            <li>No illegal, infringing, or harmful content or activity.</li>
            <li>No attempts to breach security, disrupt, or overload the Service.</li>
            <li>No use that violates the rights or privacy of others.</li>
            <li>You are responsible for the data you store and for obtaining any consents required from your own end users.</li>
          </ul>

          <h2>3. Plans &amp; billing</h2>
          <ul>
            <li>Paid plans are billed in advance, at a flat monthly price in US dollars, on a recurring basis until cancelled. Prices exclude applicable taxes.</li>
            <li>Fees are charged to your payment method on file via our payment processors.</li>
            <li>Moving to a higher plan is charged at once, with credit for the unused part of the current period (pro rata).</li>
            <li>You can cancel any time in Dashboard &gt; Billing. A cancellation, or a move to a cheaper plan, takes effect at the end of the current paid period.</li>
            <li>If a renewal payment fails and is still unpaid after 3 days, the organization&apos;s account is frozen until the payment goes through.</li>
            <li>Except where required by law, fees are non-refundable.</li>
          </ul>

          <h2>4. Your content</h2>
          <p>
            You retain ownership of the data and content you store. You grant us the limited
            rights needed to host and operate the Service on your behalf. You are responsible
            for keeping your own backups where appropriate.
          </p>

          <h2>5. Availability</h2>
          <p>
            We strive for high availability but do not guarantee uninterrupted service. We
            may perform maintenance and may modify or discontinue features with reasonable
            notice where practical.
          </p>

          <h2>6. Termination</h2>
          <p>
            You may stop using the Service at any time. We may suspend or terminate access
            for breach of these Terms or to protect the Service. Upon termination, your data
            may be deleted after a reasonable period.
          </p>

          <h2>7. Disclaimers &amp; liability</h2>
          <p>
            The Service is provided &quot;as is&quot; without warranties of any kind. To the maximum
            extent permitted by law, we are not liable for indirect, incidental, or
            consequential damages, and our total liability is limited to the amounts you paid
            in the 12 months preceding the claim.
          </p>

          <h2>8. Changes</h2>
          <p>
            We may update these Terms; material changes will be reflected by the
            &quot;Last updated&quot; date. Continued use after changes constitutes acceptance.
          </p>

          <h2>9. Contact</h2>
          <p>
            Questions: <a href="mailto:support@talyasmart.com">support@talyasmart.com</a>.
          </p>

          <h2>Marketing communications</h2>
          <p>
            Creating an account does not by itself mean you agree to receive promotional
            communications. We send promotional messages about basefyio, and about related
            products and services operated by the same company, only if you ticked the
            separate, optional marketing box when you signed up. You can withdraw that
            consent at any time by using the unsubscribe option in a message or by writing
            to <a href="mailto:support@talyasmart.com">support@talyasmart.com</a>. Service,
            security, billing, and account notices are not marketing and we continue to send
            them.
          </p>

          <p className="text-body-sm text-muted-foreground">
            This document is provided for transparency and may be updated to reflect legal
            review for your jurisdiction.
          </p>
        </Prose>
        </Measure>
      </Container>
    </SiteShell>
  );
}
