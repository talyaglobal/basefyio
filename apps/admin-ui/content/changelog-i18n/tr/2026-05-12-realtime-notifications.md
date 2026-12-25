---
date: 2026-05-12
slug: realtime-notifications
title: Bildirimler artık gerçek zamanlı
kind: feature
version: v1.0.2
summary: Yeni geri bildirim, yorum veya durum değişikliği mi var? Artık anında haberiniz oluyor.
---

Önceden bir kullanıcı geri bildirim gönderdiğinde onu görmek için sayfayı yenilemeniz veya birkaç saniye beklemeniz gerekiyordu.

Artık değil. Bir şey olur olmaz bildirim ziliniz çalıyor — beklemek yok.

## Hangi olaylar gerçek zamanlı bildirim tetikler?

- **Yeni geri bildirim geldi** — Yöneticilere anında iletilir.
- **Geri bildirim durumu değişti** — Geri bildirimin yazarına ve yöneticilere görünür.
- **Yeni yorum eklendi** — Bildirimde yorumun önizlemesi görünür.

## Ne kadar hızlı?

Önceden ortalama 15 saniyelik bir gecikme vardı. Şimdi 1 saniyenin altında. Gerçekten gerçek zamanlı.

## Bir sorun çıkarsa?

Gerçek zamanlı bildirimleri kapatmanız gerekirse uygulamayı yeniden deploy etmeden bir ortam değişkeniyle kapatabilirsiniz. Kapalıyken bildirimler gelmez ama uygulama normal çalışmaya devam eder; değişiklikleri yalnızca sayfayı yenileyerek görürsünüz.
