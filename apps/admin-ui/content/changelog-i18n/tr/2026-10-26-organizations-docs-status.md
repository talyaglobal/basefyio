---
date: 2026-10-26
slug: organizations-docs-status
title: Organizasyonlar, kendi sitesinde dokümantasyon ve aylık geçmişli durum sayfası
kind: feature
version: v2.9.1
summary: Ekipler, kendi sayfaları ve rol bazlı izinleri olan organizasyonlara dönüşüyor, dokümantasyon docs.basefyio.com'a taşınıyor ve status.basefyio.com her bileşeni kontrolleriyle, aylık kayıtlarıyla ve abone olabileceğiniz olay e-postalarıyla gösteriyor.
---

## Organizasyonlar

Ekibiniz artık bir **organizasyon**: `/dashboard/org/…` altında herkese açık bir adresi, bir türü (şirket, girişim, ajans, eğitim, kâr amacı gütmeyen, açık kaynak, kişisel), açıklaması, web sitesi ve logosu, ayrıca kendi Genel bakış, Projeler, Üyeler, Faturalandırma ve Ayarlar sayfaları var. Eski Ekip ve Faturalandırma bağlantıları hâlâ çalışıyor ve oraya yönlendiriyor. Yöneticiler ve üyeler, sahibin Üyeler sayfasında belirlediği **rol bazlı izinlere** (proje oluşturma, silme, geri yükleme ve taşıma; üye davet etme ve çıkarma; entegrasyonlar; faturalandırma; veritabanı parolasını sıfırlama) sahip. Devre dışı bırakılmış bir projeyi yalnızca oluşturan değil, **her üye yeniden etkinleştirebiliyor**.

## Dokümantasyon

Dokümanlar artık aynı rehberlerle (Data Engine, Bağlanma, Gerçek zamanlı, Kimlik doğrulama, Depolama, API, SDK, CLI, Güvenlik ve RLS, Kendi sunucunuzda çalıştırma) **https://docs.basefyio.com** adresinde. Eski tüm `basefyio.com/docs/…` adresleri kalıcı olarak yönlendiriyor, paneldeki Dokümanlar menüsü de yeni siteyi gösteriyor.

## Durum sayfası

**https://status.basefyio.com** artık durum sayfasının kendisi. Otomatik olarak kontrol edilen altı bileşeni (API, panel, kimlik doğrulama, veritabanı endpoint'i, depolama, gerçek zamanlı) her kontrolün neyi denediğiyle, üzerine gelebileceğiniz günlük kareler, ayın hedefe göre erişilebilirliği ve ay gezgini ile gösteriyor: her ay bittiğinde kaydedilir ve kalır. Proje hazırlama, yedeklemeler, faturalandırma, web sitesi ve e-posta teslimatı da açık bir olayın onlara verdiği durumla birlikte görünüyor. **Güncellemelere abone olun**, bir olay açıldığında, değiştiğinde veya çözüldüğünde size bir e-posta gönderir (önce adresi onaylayın; her e-postada abonelikten çıkma bağlantısı var), **Sorun bildirin** ise doğrudan desteğe ulaşır. Faturalandırma sayfanız, kapsanan göstergelerin o ayki erişilebilirliğini gösterir.

## Ayrıca

- API yanıtları artık `RateLimit-Limit`, `RateLimit-Remaining` ve `RateLimit-Reset` başlıklarını taşıyor, böylece istemciler hızlarını ayarlayabiliyor; limitler şimdilik izleniyor, uygulanmıyor.
- 2026-10-20'den sonra oluşturulan projelerde eksik kalan salt okunur veritabanı rolleri otomatik olarak geri eklendi.
- Platform sürümü `GET /api/health` üzerinde bildiriliyor ve panel kenar çubuğunun altında gösteriliyor.
