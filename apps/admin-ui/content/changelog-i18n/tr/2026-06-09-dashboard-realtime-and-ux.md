---
date: 2026-06-09
slug: dashboard-realtime-and-ux
title: "Gerçek zamanlı panel, yeniden tasarlanan Tablo editörü ve kullanım iyileştirmeleri"
kind: improvement
version: v2.1.0
summary: Tüm panel sayfaları artık sayfayı yenilemeden gerçek zamanlı güncelleniyor. Tablo editörü daha sade bir düzene ve veri için daha fazla ekran alanına sahip. Ayrıca yeni sürüm notu bildirimleri, daha akıllı içe aktarma pencereleri ve küçük iyileştirmeler.
---

## Her yerde gerçek zamanlı

Panelin tamamı artık değişiklikleri sayfayı yenilemeye gerek kalmadan anında yansıtıyor.

- **Klasörler ve etiketler** artık gerçek zamanlı olaylarla yayınlanıyor. Bir klasör veya etiket oluşturmak, yeniden adlandırmak ya da silmek tüm ekip üyelerine anında görünüyor.
- **Ana panel**, herhangi bir ekip etkinliğinde proje sayılarını, üye listelerini ve istatistikleri otomatik yeniliyor.
- **Faturalandırma, Ekip ayarları ve diğer tüm sayfalar** ortak gerçek zamanlı olay sistemiyle eşit kalıyor.

---

## Tablo editörünün yeniden tasarımı

Tablo editörü, veri alanını en üst düzeye çıkarmak için yeni bir düzene kavuştu:

- Dikey alan kazanmak için ayrı “Tablo editörü” başlığı kaldırıldı.
- İşlem düğmeleri (Veri içe aktar, Yinelenenleri temizle, Yeni tablo) artık sekme çubuğuna yerleşti; açık tablo sekmelerinizin yanında derli toplu duruyor.
- Veri ızgarası alanı artık daha yüksek ve daha belirgin.

---

## Sürüm notu bildirim penceresi

Yeni bir sürüm notu yayınlandığında her panel sayfasının sağ alt köşesinde yeni bir “Yenilikler” penceresi beliriyor.

- Sürüm notunun tamamını okumak için pencereye tıklayın.
- X düğmesiyle kapatın; o not için bir daha görünmez.
- Üst üste binmeyi önlemek için içe aktarma sürerken pencere otomatik gizlenir.

---

## İçe aktarma penceresinin kararlılığı

Supabase içe aktarma penceresi artık etkin bir aktarım sırasında yanlışlıkla kapatılamıyor:

- İçe aktarma sürerken pencerenin dışına tıklamak veya Escape'e basmak artık pencereyi kapatmıyor.
- Aktarımı bilerek arka plana almak için küçültme düğmesi (−) hâlâ kullanılabilir.

---

## NoSQL koleksiyonları

basefyio artık PostgreSQL JSONB üzerine kurulu tam bir NoSQL belge deposu içeriyor — harici veritabanı gerekmiyor.

- **Koleksiyon editörü**: Her projenin altındaki yeni ve ayrı arayüzde koleksiyon oluşturabilir, JSON belgeleri ekleyebilir, filtrelerle sorgulayabilir ve indeksleri yönetebilirsiniz — hepsi panelden.
- **CRUD işlemleri**: Tekli veya toplu belge ekleme, kısmi güncelleme (birleştirme) veya tam değiştirme, ID'ye veya filtreye göre silme.
- **Sorgulama**: Belgeleri JSON söz dizimiyle filtreleyin (ör. `{"status":"active"}`), herhangi bir alana göre sıralayın, belirli alanları seçin ve sonuçları sayfalayın.
- **İndeks yönetimi**: Daha hızlı sorgular için belge alanlarına doğrudan arayüzden indeks oluşturun.
- **Herkese açık REST API**: Her koleksiyon işlemi, API anahtarıyla kimlik doğrulama ve satır düzeyinde güvenlik desteğiyle `/rest/v1/collections/...` adresindeki herkese açık REST API'den kullanılabilir.
- **Etkinlik kaydı**: Tüm koleksiyon işlemleri (oluşturma, kaldırma, ekleme, güncelleme, silme) proje etkinlik akışına kaydedilir.

---

## Diğer iyileştirmeler

- **Varsayılan ekip koruması**: Kişisel (varsayılan) ekibiniz artık arayüzden silinemiyor. Yeniden adlandırma hâlâ mümkün.
- **Silme onayı kısayolu**: Silme onayı penceresinde kalın yazılı proje adına tıklamak artık adı panoya kopyalamak yerine giriş alanına otomatik yazıyor.
- **Çöp kutusu sayacı**: Kenar çubuğundaki Çöp kutusu bölümü boşken bile öğe sayısını her zaman gösteriyor.
- **Tüm ekiplerin çöpü**: “All Teams” seçiliyken silinen projeleri görüntüleme artık doğru çalışıyor.
