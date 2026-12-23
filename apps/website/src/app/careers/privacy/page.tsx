import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { NOTICE_VERSION } from "@/components/careers/form-model";
import { CONTACT_EMAIL } from "@/components/site/nav";
import { getHeadTranslations } from "@/i18n/head-translations";
import { getOpenPostings } from "@/lib/platform-data";
import { buildMetadata } from "@/lib/seo/metadata";
import { bodyLanguage } from "@/lib/i18n/server";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";

const TITLE = "Applicant privacy notice";
const DESCRIPTION =
  "What basefyio collects when you apply for a role, why, for how long it is kept, and how to have it corrected or erased. English, with a Turkish notice (Çalışan Adayı Aydınlatma Metni).";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({ path: "/careers/privacy", title: TITLE, description: DESCRIPTION });
}

export default async function CareersPrivacyPage() {
  const [siteUrl, listing] = await Promise.all([getSiteUrlFromRequest(), getOpenPostings()]);
  const base = siteUrl.replace(/\/$/, "");
  const mail = `mailto:${CONTACT_EMAIL}`;

  const [body, t, head] = await Promise.all([bodyLanguage("/careers/privacy"), getTranslations("careers"), getHeadTranslations("careers")]);

  return (
    <SiteShell closing={false} openRoles={listing?.items.length ?? 0}>
      <Container size="prose" {...body} className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: t("common.breadcrumbHome"), schemaName: head("common.breadcrumbHome"), url: `${base}/` },
            { name: t("meta.title"), schemaName: head("meta.title"), url: `${base}/careers` },
            { name: TITLE, url: `${base}/careers/privacy`, language: body },
          ]}
        />
        <EnglishOnlyNotice className="mb-6" />
        <header className="mb-10 flex flex-col gap-3">
          <Heading level={1} size="site-h1">
            {TITLE}
          </Heading>
          <p className="text-prose text-muted-foreground">
            Version {NOTICE_VERSION}. This notice applies to people who apply for a role at basefyio. It is in English;
            the Turkish notice, <Link href="#tr">Çalışan Adayı Aydınlatma Metni</Link>, follows it.
          </p>
        </header>

        <Prose size="lg">
          <h2 id="controller">Who is responsible</h2>
          <p>
            Talya Smart, which builds and operates basefyio, is the controller of the personal data you give us when you
            apply. You can reach us about anything in this notice at <a href={mail}>{CONTACT_EMAIL}</a>, the same address
            as in our general <Link href="/privacy">privacy policy</Link>.
          </p>

          <h2 id="data">What we collect</h2>
          <p>Only what the application form asks for, plus the technical data any web request carries:</p>
          <ul>
            <li>
              <strong>About you:</strong> full name, e-mail address, where you are based, and a phone number if you give
              one.
            </li>
            <li>
              <strong>Your work:</strong> your CV (a PDF or DOCX file), links to your GitHub, LinkedIn or website if you
              give them, your answer to what you built and are proud of, and, on an open application, what you would like
              to work on.
            </li>
            <li>
              <strong>Practical:</strong> when you could start, anything else you chose to tell us, and how you heard about
              basefyio, if you answer.
            </li>
            <li>
              <strong>Your choices:</strong> that you confirmed this notice, the version of it, the time, and whether you
              agreed to the talent pool.
            </li>
            <li>
              <strong>Technical data:</strong> the time of the application, your browser&apos;s user-agent text, and a
              one-way hash of your IP address (made with a secret key, so the address itself is not stored with your
              application). When the human check is switched on, Cloudflare Turnstile reads signals from your browser to
              tell people from automated programs.
            </li>
          </ul>
          <p>
            We do not ask for, and you should not put in your CV or answers: date of birth or age, gender, marital status,
            a photo, nationality, military service status, health information, religion, political opinions, ethnic
            origin, trade-union membership, criminal records, national identity numbers or salary expectations. If a CV
            contains such details, we do not use them to assess you.
          </p>

          <h2 id="purposes">Why we use it, and on what basis</h2>
          <ul>
            <li>
              <strong>To assess your application and to contact you about it</strong> (read it, talk with you, set a work
              sample, tell you our decision). Legal basis: taking steps at your request before a possible contract, and
              our legitimate interest in running a fair hiring process.
            </li>
            <li>
              <strong>To protect the form from abuse</strong> (limits per address, the human check, the hidden field).
              Legal basis: our legitimate interest in keeping the service secure.
            </li>
            <li>
              <strong>To keep your application for future roles</strong>, only if you tick the talent-pool box. Legal
              basis: your consent, which you can withdraw at any time.
            </li>
          </ul>
          <p>We do not use automated decision-making to reject or rank applicants, and we do not sell your data.</p>

          <h2 id="recipients">Who sees it</h2>
          <p>
            The people at basefyio who take part in hiring can read your application and open your CV. Our service
            providers process data for us under contract: the provider that hosts the application and stores the CV file,
            the provider that sends e-mail (we send you a confirmation and notify our team that an application arrived;
            the CV is never attached), and Cloudflare for the human check. We share your data with others only when the
            law requires it.
          </p>

          <h2 id="where">Where it is stored</h2>
          <p>
            Applications and CV files are stored in a private storage area that is not open to the public, in the region
            where we host the application. If you apply from outside that region, your data is sent there to be processed. If
            you apply from Türkiye, see the Turkish notice below for how that transfer is covered.
          </p>

          <h2 id="retention">How long we keep it</h2>
          <ul>
            <li>
              <strong>Unsuccessful applications:</strong> deleted 180 days after the application.
            </li>
            <li>
              <strong>With your talent-pool consent:</strong> kept for up to 24 months after the application, then
              deleted. You can withdraw the consent earlier and we delete the application.
            </li>
            <li>
              <strong>If we hire you:</strong> the application becomes part of your employment records, which have their
              own notice.
            </li>
          </ul>

          <h2 id="rights">Your rights</h2>
          <p>
            You can ask us to show you the data we hold about you, correct it, erase it, restrict its use, or give it back
            to you in a portable form. You can object to processing that rests on our legitimate interest, and withdraw
            consent (for the talent pool) at any time. Write to <a href={mail}>{CONTACT_EMAIL}</a> and quote your
            reference code (it looks like BF-7K3M9Q); we honour an erasure request within 30 days. You may also complain
            to your data protection authority, and if you are in Türkiye to the Personal Data Protection Authority (KVKK).
          </p>

          <h2 id="changes">Changes to this notice</h2>
          <p>
            When we change this notice, we change its version and date. Each application stores the version you confirmed.
          </p>
        </Prose>

        <hr className="my-12 border-border" />

        <section id="tr" lang="tr" aria-labelledby="tr-title">
          <header className="mb-8 flex flex-col gap-3">
            <Heading level={2} size="site-h2" id="tr-title">
              Çalışan Adayı Aydınlatma Metni
            </Heading>
            <p className="text-prose text-muted-foreground">
              6698 sayılı Kişisel Verilerin Korunması Kanunu&apos;nun (&quot;KVKK&quot;) 10. maddesi uyarınca hazırlanmıştır. Sürüm{" "}
              {NOTICE_VERSION}.
            </p>
          </header>

          <Prose size="lg">
            <h3>1. Veri sorumlusu</h3>
            <p>
              Kişisel verileriniz, basefyio&apos;yu geliştiren ve işleten Talya Smart tarafından, veri sorumlusu sıfatıyla
              işlenir. Bize <a href={mail}>{CONTACT_EMAIL}</a> adresinden ulaşabilirsiniz.
            </p>

            <h3>2. İşlenen kişisel veriler</h3>
            <p>Başvuru formunda sizden istenen bilgiler ve her web isteğinin taşıdığı teknik veriler işlenir:</p>
            <ul>
              <li>Kimlik ve iletişim: ad soyad, e-posta adresi, bulunduğunuz yer, verirseniz telefon numarası.</li>
              <li>
                Özgeçmiş ve mesleki bilgiler: özgeçmişiniz (PDF veya DOCX), verirseniz GitHub, LinkedIn ve web sitesi
                adresleriniz, gurur duyduğunuz çalışmaya ilişkin yanıtınız, açık başvuruda üzerinde çalışmak istediğiniz
                konu, ne zaman başlayabileceğiniz ve eklemek istediğiniz notlar.
              </li>
              <li>Tercihleriniz: aydınlatma metnini onayladığınız, onayın sürümü ve zamanı, yetenek havuzu onayınız.</li>
              <li>
                Teknik veriler: başvuru zamanı, tarayıcı bilgisi (user-agent) ve IP adresinizin gizli bir anahtarla
                üretilmiş tek yönlü özeti (IP adresinin kendisi başvurunuzla birlikte saklanmaz). İnsan doğrulaması açık
                olduğunda Cloudflare Turnstile, insanları otomatik programlardan ayırmak için tarayıcınızdan sinyaller
                okur.
              </li>
            </ul>
            <p>
              Doğum tarihi veya yaş, cinsiyet, medeni durum, fotoğraf, uyruk, askerlik durumu, sağlık bilgisi, din,
              siyasi görüş, etnik köken, sendika üyeliği, sabıka kaydı, T.C. kimlik numarası ve maaş beklentisi gibi
              bilgileri istemiyoruz; özgeçmişinize veya yanıtlarınıza bunları yazmamanızı rica ederiz. Özel nitelikli
              kişisel veriler başvurunuzun değerlendirilmesinde kullanılmaz.
            </p>

            <h3>3. İşleme amaçları ve hukuki sebepler</h3>
            <ul>
              <li>
                Başvurunuzu değerlendirmek, sizinle iletişime geçmek, görüşme ve çalışma örneği süreçlerini yürütmek ve
                kararımızı bildirmek. Hukuki sebep: KVKK m. 5/2-c (sözleşmenin kurulması için gerekli olması) ve m. 5/2-f
                (meşru menfaat).
              </li>
              <li>
                Başvuru formunu kötüye kullanımdan korumak ve bilgi güvenliğini sağlamak. Hukuki sebep: KVKK m. 5/2-f
                (meşru menfaat).
              </li>
              <li>
                Başvurunuzu gelecekteki pozisyonlar için saklamak, yalnızca &quot;yetenek havuzu&quot; kutusunu işaretlerseniz.
                Hukuki sebep: açık rızanız; dilediğiniz zaman geri çekebilirsiniz.
              </li>
            </ul>
            <p>Başvurunuz hakkında yalnızca otomatik yollarla karar verilmez.</p>

            <h3>4. Verilerin aktarılması</h3>
            <p>
              Verilerinize, işe alım sürecine katılan basefyio çalışanları erişir. Hizmet sağlayıcılarımız sözleşme
              kapsamında bizim adımıza veri işler: başvuruyu barındıran ve özgeçmiş dosyasını saklayan barındırma
              sağlayıcısı, e-posta gönderim sağlayıcısı (özgeçmişiniz e-postaya eklenmez) ve insan doğrulaması için
              Cloudflare. Kanunen zorunlu olmadıkça verileriniz üçüncü kişilerle paylaşılmaz.
            </p>
            <p>
              Başvurular ve özgeçmiş dosyaları, uygulamayı barındırdığımız bölgede, herkese açık olmayan özel bir depolama
              alanında saklanır. Türkiye&apos;den başvurduğunuzda verileriniz yurt dışına, bu bölgeye aktarılmış olur; bu
              aktarım KVKK m. 9 kapsamındaki şartlara uygun olarak yapılır.
            </p>

            <h3>5. Saklama süresi</h3>
            <ul>
              <li>Olumsuz sonuçlanan başvurular, başvuru tarihinden 180 gün sonra silinir.</li>
              <li>
                Yetenek havuzu onayı verdiyseniz başvurunuz, başvuru tarihinden itibaren en fazla 24 ay saklanır ve
                sonra silinir. Onayı daha önce geri çekerseniz başvurunuz silinir.
              </li>
              <li>İşe alınırsanız başvurunuz, ayrı bir aydınlatma metni bulunan personel dosyanızın parçası olur.</li>
            </ul>

            <h3>6. Haklarınız (KVKK m. 11)</h3>
            <p>
              Kişisel verilerinizin işlenip işlenmediğini öğrenme, işlenmişse bilgi talep etme, işlenme amacını ve amaca
              uygun kullanılıp kullanılmadığını öğrenme, yurt içinde veya yurt dışında aktarıldığı üçüncü kişileri
              bilme, eksik veya yanlış işlenmişse düzeltilmesini isteme, KVKK m. 7 kapsamında silinmesini veya yok
              edilmesini isteme, bu işlemlerin aktarıldığı üçüncü kişilere bildirilmesini isteme, işlenen verilerin
              münhasıran otomatik sistemlerle analiz edilmesi suretiyle aleyhinize bir sonuç çıkmasına itiraz etme ve
              kanuna aykırı işleme nedeniyle zarara uğramanız hâlinde zararın giderilmesini talep etme haklarına
              sahipsiniz.
            </p>
            <p>
              Taleplerinizi başvuru referans kodunuzla birlikte <a href={mail}>{CONTACT_EMAIL}</a> adresine
              iletebilirsiniz. Silme taleplerini 30 gün içinde yerine getiririz. Ayrıca Kişisel Verileri Koruma
              Kurumu&apos;na şikâyette bulunma hakkınız saklıdır.
            </p>
          </Prose>
        </section>
      </Container>
    </SiteShell>
  );
}
