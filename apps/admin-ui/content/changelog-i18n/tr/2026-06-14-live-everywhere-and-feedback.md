---
date: 2026-06-14
slug: live-everywhere-and-feedback
title: "Her yerde canlı güncellemeler, düzenlenebilir geri bildirim yorumları ve daha sade bir CLI girişi"
kind: feature
version: v2.6.0
summary: Tüm panel artık elle yenileme olmadan gerçek zamanlı güncelleniyor, geri bildirim yorumları ve yanıtları düzenlenip silinebiliyor, basefyio CLI giriş sayfası da sade bir tasarıma kavuştu.
---

## Panelin tamamında canlı güncellemeler

Gerçek zamanlı artık yalnızca veri ızgarası için değil. Her proje ekranı, bir şey değiştiği anda kendini yeniliyor — her açık sekmede, her cihazda:

- **Tablolar** — ekleme/güncelleme/silme ve şema değişikliklerinde satırlar ve tablo listesi güncellenir
- **Depolama** — yükleme, silme ve bucket değişikliklerinde bucket ve dosya listeleri güncellenir
- **Kimlik doğrulama** — kullanıcılar oluşturuldukça, düzenlendikçe veya kaldırıldıkça liste güncellenir
- **Yedekleme ve dışa aktarma** — bulut yedekleri biter bitmez görünür
- **Geri bildirim** — yeni yorumlar, düzenlemeler, durum değişiklikleri ve silmeler anında görünür

İki sekme açın, birinde bir şeyi değiştirin ve diğerinin ayak uydurduğunu izleyin — yenile düğmesine gerek yok.

## Geri bildirim yorumlarını düzenleyin ve silin

Yorumlar ve yanıtlar artık **düzenlenebiliyor** ve **silinebiliyor**:

- Yazarlar kendi yorumlarını düzenleyebilir (“düzenlendi” işareti gösterilir) ve silebilir
- Bir yorumu silmek yanıtlarını korur — konu bütün kalır
- Her düzenleme ve silme, geri bildirimin etkinlik geçmişine kaydedilir

## Daha sade bir CLI girişi

`basefyio login` sonrasında açılan tarayıcı onay sayfası sade bir tasarıma kavuştu; makine, CLI, Node ve platform bilgilerinizi gösteriyor. Kafa karıştıran otomatik kapanma geri sayımı kalktı — sayfa artık sekmeyi güvenle kapatabileceğinizi söylüyor.

## Güvenilirlik düzeltmeleri

- Proje **dışa aktarma ve geri yükleme** işlemleri artık projenin kimlik doğrulamasını bozmuyor — geri yüklenen projelerde girişler çalışmaya devam ediyor ve dışa aktarımlar sorunsuz tamamlanıyor
- Geri yükleme ilk denemede, yanıltıcı “zaten var” uyarısı olmadan gerçekleşiyor
