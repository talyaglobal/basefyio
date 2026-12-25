---
date: 2026-07-07
slug: api-tokens-and-deactivate
title: "API token’ları, projeyi devre dışı bırakma, ayrı bir Gerçek zamanlı sayfası ve daha sağlam Kimlik doğrulama"
kind: feature
version: v2.9.0
summary: Ajanlarınızın ve betiklerinizin hesabınızı API üzerinden yönetebilmesi için kapsamlı API token’ları üretin, veri kaybetmeden plan yeri açmak için projeleri devre dışı bırakın, gerçek zamanlıyı kendi sayfasından yönetin ve bozulan bir kimlik doğrulama realm’ini tek tıkla kurtarın.
---

## API token’ları — ajanlarınız hesabınızı yönetsin

**Hesap → API token’ları**, bir ajanın veya betiğin REST API üzerinden sizin adınıza işlem yapmasını sağlayan **kapsamlı kişisel erişim token’ları** (`bf_pat_…`) üretmek için yeni bir sayfa — panele giriş yapmak gerekmez.

- **Ayrıntılı kapsamlar.** Token'a yalnızca ihtiyaç duyduğu izinleri verin: `projects:read`, `sql:run`, `storage:write`, `realtime:write`, `auth:read` ve daha fazlası; kaynağa göre gruplanmış, tek tıkla *tümünü seç* seçeneğiyle.
- **Bir kez gösterilir.** Gizli değer oluşturma sırasında tek bir kez görüntülenir, sonrasında yalnızca ön eki saklanır — token'ın kendisini asla değil, SHA-256 özetini tutarız.
- **Tam yaşam döngüsü.** Gizli değeri döndürmek için token'ı yenileyin veya bir ajanın erişimini hemen kesmek için iptal edin. Kısa ömürlü otomasyonlar için isteğe bağlı bir son kullanma tarihi belirleyin.

Token'lara bağlanan ilk alan **gerçek zamanlı bağlamalar**: `realtime:write` izinli bir token tutan ajan, projelerinizdeki herhangi bir tablo için gerçek zamanlıyı açıp kapatabilir. Zamanla daha fazla endpoint token kabul edecek.

Ayrıntılı kullanım rehberi dokümanlarda **API token’ları** başlığı altında.

## Projeyi devre dışı bırakın — veri silmeden yer açın

Yeni bir proje için yer lazım ama eskisini silmeye hazır değil misiniz? Onu **devre dışı bırakın**.

- **Dondurulur, yok olmaz.** Devre dışı bırakılan proje kullanıma kapanır ama verileri, kimlik doğrulaması ve depolaması olduğu gibi korunur.
- **Plan kotanızdan düşer.** Devre dışı projeler planınızın proje limitine **sayılmaz**; açılan yer hemen yeni bir proje için kullanılabilir.
- **Tek tıkla yeniden etkinleştirme.** İstediğiniz zaman geri getirin; yeniden etkinleştirmek için boş bir proje yeri yeterlidir. Limitinizdeyseniz planı yükseltmenizi ya da önce başka bir projeyi silmenizi veya devre dışı bırakmanızı söyleriz.
- **14 günlük saklama.** Devre dışı kalan proje 14 gün sonra kalıcı olarak kaldırılır. Devre dışı projeleri proje kenar çubuğunda, Çöp kutusu'nun hemen altındaki **Devre dışı** bölümünde bulabilirsiniz.

Etkin projelerde artık yeni bir **turkuaz** durum rozeti var; devre dışı olanlar ise ilk bakışta ayırt edebilmeniz için nötr **gri** bir rozet taşıyor.

## Ayrı bir Gerçek zamanlı sayfası

Gerçek zamanlı, Ayarlar'dan çıkıp **kendi proje sayfasına** taşındı; hangi tablo ve koleksiyonların değişiklik olayı yayınlayacağını yönetmek artık ön planda — üstelik API token’ları ve proje servis anahtarlarıyla betiklenebiliyor.

## Daha sağlam kimlik doğrulama

- **Tek tıkla realm onarımı.** Bir projenin kimlik doğrulama arka ucu hatalı duruma düşerse Kimlik doğrulama sayfası artık yeni bir realm hazırlayıp projeyi ona yönlendiren **Kimlik doğrulamayı onar** düğmesiyle birlikte anlaşılır bir hata gösteriyor — destek talebine gerek yok.
- **Düzgün hata yanıtları.** Erişilemeyen bir arka uca giden kimlik doğrulama çağrıları artık kafa karıştıran bir 500 yerine temiz bir 502 döndürüyor, böylece panel yanıt vermeye devam ediyor.
