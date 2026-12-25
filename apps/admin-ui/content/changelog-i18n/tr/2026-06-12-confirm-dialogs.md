---
date: 2026-06-12
slug: in-app-confirm-dialogs
title: "Panel genelinde yenilenmiş onay pencereleri"
kind: improvement
version: v2.4.1
summary: Tarayıcının yerel confirm() pencereleri artık yok. Bucket, satır, belge, proje, kayıtlı sorgu veya kullanıcı silmek gibi her yıkıcı işlem artık temanıza uyan, uygulama içi bir pencereyle onay istiyor.
---

## Her yerde uygulama içi onay

Paneldeki tüm yıkıcı işlemler artık tarayıcının yerel penceresi yerine tutarlı ve temaya duyarlı bir onay penceresi kullanıyor:

- **Depolama** — bucket ve dosya silme
- **Tablo editörü** — satır silme, tablo kaldırma, yinelenen temizliği
- **Koleksiyonlar** — belge ve koleksiyon silme
- **Sorgu editörü** — kayıtlı sorguları silme
- **Kimlik doğrulama** — proje kullanıcılarını kaldırma
- **Projeler** — çöpe atma, geri yükleme ve kalıcı silme akışları
- **Ekip** — üye çıkarma, davet iptali, entegrasyon bağlantısını kesme
- **Yönetim ve geri bildirim** — moderasyon işlemleri

Yıkıcı onaylar görsel olarak ayrışıyor (kırmızı vurgu), klavyeyle kapatılabiliyor ve koyu modda doğru görünüyor — akışı bölen, işletim sistemi görünümlü rahatsız pencereler yok artık.
