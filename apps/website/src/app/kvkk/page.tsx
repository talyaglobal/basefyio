import type { Metadata } from "next";
import { CookieSettingsButton } from "@/components/cookie-settings-button";
import { SiteShell } from "@/components/site-shell";
import { buildMetadata } from "@/lib/seo/metadata";
import { CompanyBlock } from "@/components/page/company-block";
import { PageHeader, Measure } from "@/components/page/parts";
import { Container } from "@/ui/container";
import { Prose } from "@/ui/prose";

const TITLE = "KVKK Aydınlatma Metni";
const DESCRIPTION =
  "6698 sayılı Kişisel Verilerin Korunması Kanunu kapsamında basefyio tarafından işlenen kişisel verilere ilişkin aydınlatma metni.";
const UPDATED = "23 Aralık 2026";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({ path: "/kvkk", title: TITLE, description: DESCRIPTION });
}

export default function KvkkPage() {
  return (
    <SiteShell>
      <Container className="py-10 md:py-14">
        <PageHeader title={TITLE} meta={`Son güncelleme: ${UPDATED}`} />

        <Measure>
        <Prose>
          <p>
            İşbu aydınlatma metni, 6698 sayılı Kişisel Verilerin Korunması Kanunu
            (&quot;KVKK&quot;) uyarınca, veri sorumlusu sıfatıyla Talya Smart (&quot;basefyio&quot;)
            tarafından kişisel verilerinizin işlenmesine ilişkin olarak hazırlanmıştır.
          </p>

          <h2>1. Veri Sorumlusu</h2>
          <p>
            Kişisel verileriniz, veri sorumlusu olarak Talya Smart tarafından aşağıda
            açıklanan kapsamda işlenmektedir. İletişim: <a href="mailto:support@talyasmart.com">support@talyasmart.com</a>.
          </p>
          <CompanyBlock />

          <h2>2. İşlenen Kişisel Veriler</h2>
          <ul>
            <li><strong>Kimlik ve iletişim:</strong> ad-soyad, e-posta adresi.</li>
            <li><strong>Hesap verileri:</strong> şifre (kimlik sağlayıcımızda özetlenmiş/şifreli olarak), takım ve üyelik bilgileri.</li>
            <li><strong>Ödeme verileri:</strong> abonelik ve fatura bilgileri. Kart bilgileri yalnızca ödeme kuruluşu (Stripe) tarafından işlenir; sunucularımızda saklanmaz.</li>
            <li><strong>İşlem güvenliği verileri:</strong> IP adresi, log kayıtları, cihaz/tarayıcı bilgisi ve denetim kayıtları.</li>
            <li><strong>Proje verileri:</strong> projelerinizde oluşturduğunuz veritabanı, dosya ve kullanıcı içerikleri.</li>
          </ul>

          <h2>3. İşleme Amaçları</h2>
          <ul>
            <li>Hizmetin sunulması, sürdürülmesi ve güvenliğinin sağlanması.</li>
            <li>Ödeme ve abonelik süreçlerinin yürütülmesi.</li>
            <li>Hizmet, güvenlik ve hesap bildirimlerinin iletilmesi.</li>
            <li>Hukuki yükümlülüklerin yerine getirilmesi ve kötüye kullanımın önlenmesi.</li>
          </ul>

          <h2>4. Hukuki Sebepler</h2>
          <p>
            Kişisel verileriniz; sözleşmenin kurulması/ifası, hukuki yükümlülüklerimizin
            yerine getirilmesi, meşru menfaatlerimiz ve gerekli hallerde açık rızanıza
            dayanılarak (KVKK m.5) işlenmektedir.
          </p>

          <h2>5. Aktarım</h2>
          <p>
            Verileriniz, hizmetin sağlanması amacıyla sınırlı olarak altyapı ve hizmet
            sağlayıcılarımızla (ödeme kuruluşları: Stripe, PayPal ve payfyio; kayıt formunda
            insan doğrulaması için Cloudflare Turnstile; web sitesine ve panele gelen
            isteklerin iletilmesi ve korunması için Cloudflare; Google veya GitHub ile oturum
            açmayı seçtiğinizde Google ve GitHub; e-posta sağlayıcımız tsmartSend; barındırma
            sağlayıcısı Hetzner; veritabanı yedeklerinin saklanması için Cloudflare R2; web
            sitesi analitiği için Google Analytics ve DataFast; yapay
            zekâ özelliklerini kullandığınızda Anthropic, OpenAI veya Google Gemini gibi model
            sağlayıcıları) ve yasal olarak yetkili kamu kurum/kuruluşlarıyla, KVKK m.8 ve
            m.9&apos;a uygun şekilde paylaşılabilir. Güncel liste: <a href="/subprocessors">alt
            işleyiciler sayfası</a>.
          </p>

          <p>
            Web sitemizdeki analitik çerezler (Google Analytics ve DataFast) yalnızca onay
            verirseniz yüklenir. Çerezlerin ve tarayıcı depolamasının tam listesi{" "}
            <a href="/privacy">Privacy Policy</a> sayfasındaki &quot;Cookies and storage&quot;
            tablosundadır. Tercihinizi dilediğiniz zaman değiştirebilirsiniz:{" "}
            <CookieSettingsButton className="text-primary underline" />
          </p>

          <h2>6. Saklama Süresi</h2>
          <p>
            Kişisel verileriniz, ilgili mevzuatta öngörülen veya işleme amacının gerektirdiği
            süre boyunca saklanır; sürenin sonunda silinir, yok edilir veya anonim hale
            getirilir.
          </p>

          <h2>7. İlgili Kişinin Hakları (KVKK m.11)</h2>
          <p>
            Kişisel verilerinizin işlenip işlenmediğini öğrenme, bilgi talep etme, işleme
            amacını öğrenme, düzeltilmesini/silinmesini isteme, işleme itiraz etme ve
            zararın giderilmesini talep etme haklarına sahipsiniz. Taleplerinizi
            <a href="mailto:support@talyasmart.com"> support@talyasmart.com</a> adresine
            iletebilirsiniz.
          </p>

          <h2>8. Değişiklikler</h2>
          <p>
            Bu aydınlatma metni zaman zaman güncellenebilir; önemli değişiklikler yukarıdaki
            &quot;Son güncelleme&quot; tarihine yansıtılır.
          </p>

          <h2>Marketing communications</h2>
          <p>
            <strong>Data controller:</strong> Talya Smart, <a href="mailto:support@talyasmart.com">support@talyasmart.com</a>.
          </p>
          <ul>
            <li><strong>Purpose:</strong> sending promotional communications about basefyio and about related products and services operated by the same company, using your name and email address.</li>
            <li><strong>Legal basis (KVKK Art. 5):</strong> your explicit consent, given only by ticking the separate, optional marketing box when you create your account. Creating an account is not consent to marketing, and the box is not ticked by default. We record when and where you consented and the version of the notice in force. Withdrawing consent does not affect service, security, billing, or account notices.</li>
            <li><strong>Recipients:</strong> your data is not sold. It is shared only with the service providers that deliver our email (processing on our behalf) and with authorised public bodies where the law requires it (KVKK Art. 8 and 9).</li>
            <li><strong>Your rights under KVKK Art. 11:</strong> you may learn whether your data is processed, request information, learn the purpose, request correction or deletion, object to the processing, and claim compensation for damage. You can withdraw your consent and opt out of promotional messages at any time through the unsubscribe option in a message or by writing to <a href="mailto:support@talyasmart.com">support@talyasmart.com</a>.</li>
          </ul>

          <p className="text-body-sm text-muted-foreground">
            Bu metin şeffaflık amacıyla sunulmuştur ve hukuki incelemeyle güncellenebilir.
          </p>
        </Prose>
        </Measure>
      </Container>
    </SiteShell>
  );
}
