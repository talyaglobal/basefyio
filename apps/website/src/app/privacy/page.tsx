import { LocaleAnchor } from "@/ui/locale-link";
import type { Metadata } from "next";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { SiteShell } from "@/components/site-shell";
import { CookieSettingsButton } from "@/components/cookie-settings-button";
import { PageHeader, Measure } from "@/components/page/parts";
import { RegionalPrivacy } from "@/components/regional-privacy";
import { buildMetadata } from "@/lib/seo/metadata";
import { bodyLanguage } from "@/lib/i18n/server";
import { Container } from "@/ui/container";
import { linkClass } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";
import { CompanyBlock } from "@/components/page/company-block";

const TITLE = "Privacy Policy";
const DESCRIPTION =
  "How basefyio collects, uses, stores, and protects personal data, and the rights you have over your information.";
const UPDATED = "December 23, 2026";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({ path: "/privacy", title: TITLE, description: DESCRIPTION });
}

export default async function PrivacyPage() {
  const body = await bodyLanguage("/privacy");
  return (
    <SiteShell>
      <Container {...body} className="py-10 md:py-14">
        <EnglishOnlyNotice className="mb-6" />
        <PageHeader title={TITLE} meta={`Last updated: ${UPDATED}`} />

        <Measure>
        <Prose>
          <p>
            This Privacy Policy explains how basefyio (&quot;basefyio&quot;, &quot;we&quot;, &quot;us&quot;),
            operated by Talya Smart, handles personal data when you use our website,
            dashboard, APIs, SDK, and CLI (together, the &quot;Service&quot;). We act as a
            <strong> data controller</strong> for your account data and as a
            <strong> data processor</strong> for the end-user data you store in your projects.
          </p>
          <CompanyBlock />

          <h2>1. Data we collect</h2>
          <ul>
            <li><strong>Account data:</strong> name, email, password (stored hashed via our identity provider), and team membership. If you sign in with Google or GitHub, we receive the name and email address that provider shares with us.</li>
            <li><strong>Billing data:</strong> plan, subscription status, and invoices. Card details are handled directly by our payment processors (Stripe, PayPal and payfyio, depending on how you pay) and are never stored on our servers.</li>
            <li><strong>Project data:</strong> the databases, files, authentication users, and other content you create in your projects.</li>
            <li><strong>Usage &amp; technical data:</strong> log records, IP address, device/browser information, and audit events needed to operate and secure the Service.</li>
          </ul>

          <h2>2. How we use data</h2>
          <ul>
            <li>To provide, maintain, and secure the Service and your projects.</li>
            <li>To process payments and manage subscriptions.</li>
            <li>To communicate service, security, and account notices.</li>
            <li>To detect, prevent, and investigate abuse, fraud, and security incidents.</li>
            <li>To comply with legal obligations.</li>
          </ul>

          <h2>3. Legal bases</h2>
          <p>
            We process personal data to perform our contract with you, to pursue our
            legitimate interests in running a secure service, to comply with legal
            obligations, and — where required — based on your consent.
          </p>

          <h2>4. Sub-processors</h2>
          <p>
            We rely on a limited set of infrastructure and service providers. They process data
            only as needed to deliver the Service:
          </p>
          <ul>
            <li><strong>Payments:</strong> Stripe, PayPal and payfyio.</li>
            <li><strong>Human verification at sign-up:</strong> Cloudflare Turnstile.</li>
            <li><strong>Network in front of the website and the dashboard:</strong> Cloudflare.</li>
            <li><strong>Sign-in with a social account:</strong> Google and GitHub, only if you choose them.</li>
            <li><strong>Transactional e-mail:</strong> our mail provider, tsmartSend.</li>
            <li><strong>Hosting:</strong> Hetzner.</li>
            <li><strong>Database backups:</strong> Cloudflare (R2 storage).</li>
            <li><strong>AI features:</strong> Anthropic, OpenAI and Google (Gemini), only if you use an AI feature that runs on them.</li>
            <li><strong>Website analytics:</strong> Google Analytics and DataFast.</li>
          </ul>
          <p>
            The current list, with the purpose and the data of each, is on the{" "}
            <LocaleAnchor href="/subprocessors">sub-processors page</LocaleAnchor>.
          </p>

          <h2>Analytics and AI providers</h2>
          <p>
            Our website uses Google Analytics and DataFast to measure visits; these tools set
            cookies or similar identifiers in your browser. They load only if you accept, except
            for visitors whose browser time zone is in the United States, where they load until
            you turn them off. A browser with an unrecognised time zone is asked like everyone
            else. We honor Global Privacy Control everywhere. You can change your choice at any
            time: <CookieSettingsButton className={linkClass} />. When you use an AI feature, the
            content you send to it is processed by an AI model provider (Anthropic, OpenAI or
            Google Gemini, depending on the feature).
          </p>

          <h2>Cookies and storage</h2>
          <p>
            What the website and the dashboard keep in your browser. Only the analytics rows are
            optional; the others are needed to sign you in, remember a choice or run the page.
          </p>
          <p>
            The website opens in the language you chose in the language menu. If you have not
            chosen one, it picks the language from the country your connection comes from, and
            then from your browser&apos;s language. The country is used for that request only
            and is not stored.
          </p>
          <Table caption="Cookies and browser storage" density="prose">
            <THead>
              <Tr>
                <Th>Name</Th>
                <Th>Kind</Th>
                <Th>Purpose</Th>
                <Th>Needs consent</Th>
              </Tr>
            </THead>
            <TBody>
              <Tr>
                <Th scope="row"><code>bf_analytics_consent</code></Th>
                <Td>Local storage, website</Td>
                <Td>Your analytics choice (granted or denied). Kept until you clear it.</Td>
                <Td>No</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>theme</code></Th>
                <Td>Local storage, website</Td>
                <Td>Your colour theme (system, light or dark).</Td>
                <Td>No</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>bf_locale</code></Th>
                <Td>Cookie, website and dashboard</Td>
                <Td>The language you chose in the language menu, kept for one year so every page opens in it.</Td>
                <Td>No</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>bf_site_locale</code></Th>
                <Td>Session cookie, website and dashboard</Td>
                <Td>The language the website was showing when you followed a link to the dashboard, so the sign-in page opens in the same language. It holds the language code only and ends when you close the browser.</Td>
                <Td>No</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>bf_tz_locale</code></Th>
                <Td>Session cookie, dashboard</Td>
                <Td>The language that matches your browser&apos;s time zone, used only when neither a choice nor your browser&apos;s language settles it. It ends when you close the browser.</Td>
                <Td>No</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>bf-tabs:*</code></Th>
                <Td>Local storage, website</Td>
                <Td>The tab you picked in code samples, so the same tab opens elsewhere.</Td>
                <Td>No</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>basefyio-careers-draft:*</code></Th>
                <Td>Local storage, website</Td>
                <Td>A draft of a job application you have started, so it is not lost.</Td>
                <Td>No</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>basefyio_access_token</code></Th>
                <Td>Local storage, dashboard</Td>
                <Td>Keeps you signed in (short-lived access token).</Td>
                <Td>No</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>basefyio_rt</code></Th>
                <Td>HttpOnly cookie, dashboard</Td>
                <Td>The refresh token that renews your session, for up to 30 days. Sent only to the sign-in endpoints.</Td>
                <Td>No</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>basefyio_rt_set</code>, <code>basefyio_logged_in</code>, <code>basefyio_root</code></Th>
                <Td>Cookies, dashboard</Td>
                <Td>Markers that a session exists, so the dashboard and the website can show the right links.</Td>
                <Td>No</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>basefyio_mobile_login</code></Th>
                <Td>Session storage, dashboard</Td>
                <Td>Remembers that a sign-in request from the mobile app is waiting, so that signing in returns to it. It holds a page address and a time, is used for 15 minutes and ends with the tab.</Td>
                <Td>No</Td>
              </Tr>
              <Tr>
                <Th scope="row">Cloudflare Turnstile</Th>
                <Td>Set by Cloudflare, sign-up form</Td>
                <Td>Tells people from bots on the sign-up form. Cloudflare may store its own identifiers for this.</Td>
                <Td>No</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>_ga</code>, <code>_ga_*</code></Th>
                <Td>Cookies, Google Analytics</Td>
                <Td>Counts visits and pages on the website.</Td>
                <Td>Yes, except where the time zone is in the United States</Td>
              </Tr>
              <Tr>
                <Th scope="row"><code>datafast_*</code></Th>
                <Td>Cookies, DataFast</Td>
                <Td>Counts visits and pages on the website.</Td>
                <Td>Yes, except where the time zone is in the United States</Td>
              </Tr>
            </TBody>
          </Table>

          <h2>5. Data retention</h2>
          <p>
            We keep account and billing data for as long as your account is active and as
            required by law. Project data is retained until you delete it; deleted projects
            are held briefly in a recoverable state before permanent removal. Backups are
            rotated on a regular schedule.
          </p>

          <h2>6. Security</h2>
          <p>
            We use encryption in transit, access controls, a separate database and login role
            for each project, an optional IP allow list, and audit logging. No method of transmission or storage is completely secure,
            but we work to protect your data using industry-standard safeguards.
          </p>

          <h2>7. Your rights</h2>
          <p>
            Depending on your jurisdiction, you may have the right to access, correct,
            export, restrict, or delete your personal data, and to object to certain
            processing. To exercise these rights, contact us at the address below.
          </p>

          <h2>8. International transfers</h2>
          <p>
            Project data is stored in the region the project runs in, and we do not move it to another
            region on our own. Where data is transferred across borders, we apply appropriate safeguards
            consistent with applicable data-protection law.
          </p>

          <h2>9. Children</h2>
          <p>The Service is not directed to children under 16, and we do not knowingly collect their data.</p>

          <h2>10. Changes</h2>
          <p>
            We may update this policy from time to time. Material changes will be reflected
            by the &quot;Last updated&quot; date above.
          </p>

          <h2>11. Contact</h2>
          <p>
            Questions or requests: <a href="mailto:support@talyasmart.com">support@talyasmart.com</a>.
          </p>

          <h2>Marketing communications</h2>
          <p>
            Creating an account is not consent to marketing. The sign-up form has a separate,
            optional box that is not ticked by default. Only if you tick it do we use your
            account data (name and email address) to send you promotional communications about
            basefyio and about related products and services operated by the same company,
            Talya Smart. We record when you gave that consent, where you gave it and the
            version of this policy in force. We do not sell your data for this purpose. You can
            withdraw consent at any time by using the unsubscribe option in a message or by
            writing to <a href="mailto:support@talyasmart.com">support@talyasmart.com</a>;
            withdrawing consent does not affect the lawfulness of earlier processing, and we
            will keep sending service, security, billing, and account notices, which are not
            marketing.
          </p>

          <RegionalPrivacy />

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
