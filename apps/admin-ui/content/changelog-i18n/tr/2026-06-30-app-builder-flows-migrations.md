---
date: 2026-06-30
slug: app-builder-flows-migrations
title: "App Builder, Akışlar, şema migration’ları ve şifrelenmiş kimlik bilgileri"
kind: feature
version: v2.8.0
summary: Yeni App Builder ile bir hesap tablosunu gerçek veritabanı tablolarına dönüştürün, Akışlar ile işlerinizi otomatikleştirin, planlanmış migration'larla şemanızı geliştirin ve proje veritabanı kimlik bilgilerinin artık diskte şifreli durmasının rahatlığını yaşayın.
---

## App Builder — hesap tablosundan gerçek bir backend'e

Yeni **App Builder** (sol kenar çubuğu), bir Excel/CSV dosyasını çalışan bir veri modeline dönüştürür:

- Bir hesap tablosu yükleyin — sayfalar, sütun türleri çıkarımla belirlenen tablolara ayrıştırılır.
- Bir alan (CRM, envanter, siparişler, İK…) tespit edilir ve varsayılan bir rol ve gezinme seti önerilir.
- Modeli inceleyip **onaylayın**, ardından gerçek ilişkisel tabloları (satır düzeyinde güvenlik ve yetkilerle) istediğiniz projede **oluşturun** — projenin **Veri** görünümlerinde hemen görünürler.

## Akışlar — kuyruk üzerinde otomasyon

Her projede artık bir **Akışlar** sekmesi var: bir tetikleyici (elle, webhook, zamanlama) ve arka plandaki bir işleyicide eşzamansız çalışan sıralı bir eylem listesi (`log`, giden `http.request`) tanımlayın; tüm çalıştırma geçmişi tutulur. Giden istekler SSRF'ye karşı korunur.

## Şema migration'ları

Veri modeliniz mi değişti? **Excel'den eşitleyin**, ardından bir migration **planlayın** — basefyio oluşturulan şemayı yenisiyle karşılaştırır, her değişikliği güvenli / incelenmeli / yıkıcı olarak sınıflandırır ve bir işlem (transaction) içinde **uygular** (yıkıcı değişiklikler açık onay ister).

## Güvenlik

- **Proje veritabanı kimlik bilgileri artık diskte şifreli** (AES-256-GCM), kullanım sırasında şeffaf biçimde çözülür — bağlanma şeklinizde değişiklik yok.
- SQL çalıştırma artık proje başına havuzlanmış bir bağlantıyı yeniden kullanıyor ve sağlamlaştırılmış bir yasaklı ifade listesiyle geliyor.
- Oturumunuz gerçekten sona ererse takılı kalmış bir ekran yerine doğrudan temiz bir giriş sayfasına yönlendirilirsiniz.

## Plan hakları

Planlar artık özellikleri proje bazında sınırlayabiliyor; böylece paketleme ve limitler platform genelinde tutarlı biçimde uygulanıyor.
