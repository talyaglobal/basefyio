// i18n-lint-disable-file -- the notice Turkish law (KVKK) asks for, published in Turkish whatever the reader's language
import { NOTICE_VERSION } from "@/components/careers/form-model";
import { CONTACT_EMAIL } from "@/components/site/nav";
import { Heading } from "@/ui/heading";
import { Prose } from "@/ui/prose";

export function TurkishApplicantNotice() {
  const mail = `mailto:${CONTACT_EMAIL}`;
  return (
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
  );
}
