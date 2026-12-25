---
date: 2026-06-02
slug: performance-and-observability
title: Daha hızlı CLI, dayanıklı proje hazırlama ve eksiksiz gözlemlenebilirlik paneli
kind: improvement
version: v1.2.1
summary: Kod bölme sayesinde CLI neredeyse anında açılıyor, Keycloak realm oluşturma otomatik yeniden deneniyor ve Yönetim paneli artık Google Search Console, Google Analytics, Stripe geliri ve yapılandırılabilir e-posta raporları içeriyor.
---

## CLI performansı

Tembel modül yükleme ve kod bölme sayesinde her `bf` komutu artık 80ms'nin altında başlıyor. `bf login` sırasında tarayıcı, modül içe aktarmalarıyla eşzamanlı açıldığı için çıktıyı daha erken görüyorsunuz.

## Keycloak dayanıklılığı

Proje oluşturma artık veritabanlarını hazırlamadan önce Keycloak'ın sağlığını kontrol ediyor. Keycloak geçici bir aksaklık yaşarsa realm oluşturma, üstel geri çekilmeyle 3 kata kadar yeniden deneniyor. Hata mesajları artık genel “Failed to provision authentication realm” yerine asıl kök nedeni içeriyor.

## Yönetim gözlemlenebilirliği

Yönetim paneli dört yeni sekme kazandı:

- **Search Console** — tıklamalar, gösterimler, CTR, ortalama konum, en çok aranan sorgular, en çok görülen sayfalar, cihaz ve ülke dağılımı
- **Analytics (GA4)** — oturumlar, kullanıcılar, sayfa görüntülemeleri, hemen çıkma oranı, ortalama süre, en çok görülen sayfalar, trafik kaynakları, cihaz ve ülke grafikleri
- **Stripe** — gelir (net/brüt/ücretler), MRR, etkin abonelikler, son tahsilatlar, PDF bağlantılı faturalar
- **E-posta raporları** — seçilebilir içerikle (kullanıcılar, projeler, ekipler, search console, analytics, stripe) günlük/haftalık/aylık/yıllık otomatik özetler yapılandırın

## Panel

- Başlıkta ve tüm sayfalarda “All Teams” görünümü
- Ekip sayfasında üye başına proje sayısı rozetleri
- Tüm panellerde cam efektli istatistik kartları
