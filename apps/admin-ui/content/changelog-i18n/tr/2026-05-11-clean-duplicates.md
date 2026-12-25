---
date: 2026-05-11
slug: clean-duplicates
title: Yinelenen satırları tek tıkla temizleyin
kind: feature
version: v1.0.1
summary: Tablonuzdaki yinelenen kayıtları bulun, kaç tanesinin silineceğini görün ve tek tıkla temizleyin.
---

Toplu veri aktarımlarından sonra tablonuzda yinelenen kayıtlar oluşabilir. Aynı e-posta adresi iki kez, aynı ürün kodu üç kez... Bunları elle temizlemek hem zahmetli hem riskli.

Artık bunu Tablo editörü'ndeki **Yinelenenleri temizle** düğmesiyle halledebilirsiniz.

## Nasıl kullanılır?

1. **Hangi sütunlar kontrol edilecek?** — Örneğin `email` sütununu seçin. E-postası aynı olan satırlar yinelenen sayılır. `brand + product_code` gibi birden çok sütunu birlikte de seçebilirsiniz.

2. **Önce sayıyı önizleyin** — Hiçbir şey kaldırılmadan önce “Kaç satır silinecek?” sorusunun yanıtını görürsünüz.

3. **Temizleyin** — Onaylayın, yinelenen satırlar silinsin. Her gruptaki en eski kayıt korunur, gerisi kaldırılır.

## Bilinmesi gerekenler

- **Geri alınamaz.** Silinen satırlar kurtarılamaz. Her zaman önce önizleyin.
- **Çok hızlı.** Milyonlarca satırda bile saniyeler içinde tamamlanır.
- Başka tablolara bağlı satırlar varsa (yabancı anahtar) sistem sizi uyarır; önce bu referansları çözmeniz gerekir.
