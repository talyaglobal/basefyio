---
date: 2026-05-25
slug: team-roles-permissions
title: Ekip Rolleri ve Ayrıntılı İzin Denetimi
kind: feature
version: v1.2.0
summary: "Ekiplerde artık tümüyle özelleştirilebilir izin matrisiyle üç rol var: Sahip, Yönetici ve Üye. Her ekip sahibi Yöneticilerin ve Üyelerin tam olarak neler yapabileceğini yapılandırabiliyor."
---

Bir ekibi yönetmek eskiden ya hep ya hiçti. Ya tam denetime sahip Sahip'tiniz ya da ekibin kendisini yönetmek dışında neredeyse her şeyi yapabilen bir Üye. Bu gerçek bir sorun yaratıyordu: gereğinden fazla erişim vermeden sorumluluk devredemiyordunuz.

Bugün bu değişiyor.

## Yenilikler neler?

### İki yerine üç rol

Her ekipte artık üç ayrı rol var:

- **Sahip** — Tam denetim. Ekibi silebilen, sahipliği devredebilen veya rol izinlerini değiştirebilen tek kişi.
- **Yönetici** — Günlük işleri yönetebilen güvenilir bir üye: kişi davet etme, entegrasyon bağlama, proje oluşturma ve silme.
- **Üye** — Projeler içinde çalışabilir ancak varsayılan olarak yönetim erişimi yoktur.

Bir üyenin rolünü değiştirmek için Ekip ayarları'nda adının yanındaki rol menüsüne tıklayın.

---

### Ekip bazında izin matrisi

Asıl güç burada. Her ekip Sahibi Ekip ayarları'nda bir **Role Permissions** paneli alıyor: her rolün tam olarak neler yapabileceğini açıp kapatabildiğiniz bir tablo.

İzinler üç kategoride gruplanıyor:

**Ekip ayarları**
- Ekibi yeniden adlandırma
- Üye davet etme ve yeniden davet etme
- Üye kaldırma
- Entegrasyonları yönetme (GitHub, Vercel)

**Projeler**
- Proje oluşturma
- Proje silme
- Silinen projeleri geri yükleme
- Projeleri ekipler arasında taşıma

**Faturalandırma**
- Faturalandırmayı ve faturaları görüntüleme
- Planları ve ödemeleri yönetme

Her izin Yönetici ve Üye rolleri için ayrı ayrı açılıp kapatılabiliyor. Sahip her zaman tam erişime sahip; o sütun kilitli.

Değişiklik yaptıktan sonra sağ alttaki **Save Changes** düğmesine basın. Açıkça onaylayana kadar hiçbir şey kaydedilmiyor.

---

### Makul varsayılanlar

Yeni bir ekip oluşturduğunuzda veya bu sürüme yükselttiğinizde varsayılanlar şöyle:

| İzin | Yönetici | Üye |
|---|---|---|
| Ekibi yeniden adlandırma | ✓ | — |
| Üye davet etme | ✓ | — |
| Üye kaldırma | ✓ | — |
| Entegrasyonları yönetme | ✓ | — |
| Proje oluşturma | ✓ | ✓ |
| Proje silme | ✓ | — |
| Proje geri yükleme | ✓ | — |
| Proje taşıma | ✓ | — |
| Faturalandırmayı görüntüleme | ✓ | — |
| Faturalandırmayı yönetme | — | — |

Bunlar yalnızca varsayılanlar. Her ekip Sahibi iş akışına uyacak şekilde ayarlayabiliyor.

---

### Bu neleri mümkün kılıyor

Açılan birkaç gerçek senaryo:

- **Müşterili serbest çalışan**: Müşterinizi yalnızca “Create projects” açık bir Üye yapın. Proje oluşturabilir ama faturalandırmaya veya entegrasyonlara dokunamaz.
- **Geliştiricili ajans**: Kıdemli geliştiricileri Yönetici yapın; ekip üyesi davet edip entegrasyonları yönetebilsinler, faturalandırma denetimi sizde kalsın.
- **Açık ekip**: Herkese eşit güveniyorsanız Üyeler için tüm izinleri açın; sistem size hiyerarşi dayatmıyor.

---

### Entegrasyon erişim denetimi

Önceden her ekip üyesi GitHub ve Vercel entegrasyonlarını bağlayıp kesebiliyordu. Bu, birinin ortak bir entegrasyonun bağlantısını yanlışlıkla kesmesi gibi durumlara yol açıyordu.

Artık entegrasyon yönetimi izin matrisine uyuyor. Yalnızca “Manage integrations” izni olan kullanıcılar bağlayabiliyor veya bağlantıyı kesebiliyor. Diğer herkes bağlı entegrasyonları yine *kullanabiliyor*; yalnızca değiştiremiyor.

---

## Teknik notlar

- İzinler veritabanında genel olarak değil, ekip bazında saklanıyor. Her ekibin kendi yapılandırması var.
- İzin kontrolü hem arka uçta (API yetkisiz istekleri reddediyor) hem ön uçta (erişimi olmayan kullanıcılar için düğmeler gizleniyor) yapılıyor.
- Mevcut ekipler veritabanı migration'ı sırasında varsayılan izin satırlarını otomatik alıyor; elle kurulum gerekmiyor.
- Sahip rolü tüm izinlere sahip olacak şekilde sabit kodlanmış ve kısıtlanamıyor.
