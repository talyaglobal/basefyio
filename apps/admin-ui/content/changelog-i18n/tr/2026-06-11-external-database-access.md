---
date: 2026-06-11
slug: external-database-access
title: "Harici veritabanı erişimi — pgAdmin, DBeaver ve daha fazlasıyla bağlanın"
kind: feature
version: v2.2.0
summary: Proje veritabanınıza artık her harici SQL istemcisinden erişilebiliyor. Verilerinize doğrudan göz atmak, sorgulamak ve yönetmek için pgAdmin, DBeaver, DataGrip, TablePlus veya psql kullanın.
---

## Her yerden bağlanın

Her basefyio projesi artık veritabanını harici bir bağlantı havuzlayıcı endpoint'i üzerinden sunuyor. Yani sevdiğiniz veritabanı aracını kullanabilirsiniz — her sorgu için basefyio paneline girmeniz gerekmez.

**Desteklenen araçlar:**

- **pgAdmin** — veritabanınız için tam görsel yönetim
- **DBeaver** — evrensel veritabanı aracı (ücretsiz ve açık kaynak)
- **DataGrip** — JetBrains veritabanı IDE'si
- **TablePlus** — modern, hafif veritabanı istemcisi
- **psql** — terminalinizden bağlanın
- PostgreSQL kablo protokolünü konuşan **her SQL istemcisi**

---

## Nasıl bağlanılır

1. Projenizi basefyio panelinde açın
2. Kenar çubuğunda **Bağlantı** bölümüne gidin
3. **Host**, **Port**, **Database**, **User** ve **Password** alanlarını kopyalayın
4. Bunları veritabanı istemcinize yapıştırın

Ya da tam **Connection URI** değerini kopyalayıp doğrudan yapıştırın — araçların çoğu URI ile içe aktarmayı destekler.

---

## Bağlantı sayfası iyileştirmeleri

Bağlantı sayfasında artık şunlar var:

- pgAdmin ve DBeaver için adım adım talimatlar içeren **Harici araçlar** hızlı bağlantı rehberi
- **Doğru harici sunucu adı** — bağlantı dizeleri artık dahili adresler yerine herkese açık endpoint'i gösteriyor
- **Parola yönetimi** — doğrudan panelden özel bir veritabanı parolası üretin veya belirleyin

---

## Yeni dokümantasyon

Dokümanlarda artık ayrı bir **[Harici veritabanı erişimi](/docs/connect)** rehberi var; şunları kapsıyor:

- Kimlik bilgilerinizi bulma
- pgAdmin, DBeaver, DataGrip, TablePlus ve terminalden bağlanma
- Bağlantı dizelerini Prisma ve Drizzle ORM'leriyle kullanma
- Bağlantı havuzlama davranışı
- Güvenlik için iyi uygulamalar
