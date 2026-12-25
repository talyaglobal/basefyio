---
date: 2026-06-29
slug: auth-session-management
title: "Eksiksiz kimlik doğrulama ve oturum yönetimi — tam bir Kullanıcılar konsolu"
kind: feature
version: v2.7.0
summary: "Proje Kimlik doğrulaması artık tam bir kimlik konsolu: kullanıcı bazlı ayrıntı panelli daha zengin bir Kullanıcılar listesi, tek tıkla sonlandırmalı realm genelinde etkin oturumlar, MFA yönetimi, yapılandırılabilir kaba kuvvet ve parola politikaları, telefon numaraları ve konum bilgili gerçek istemci IP'leri."
---

## Her proje için gerçek bir kimlik konsolu

Proje **Kimlik doğrulama**sı basit bir kullanıcı listesinden tam bir kimlik konsoluna dönüştü — barındırılan bir kimlik doğrulama sağlayıcısından bekleyeceğiniz türden oturum ve kullanıcı yönetimi. Hepsi projenizin **Kimlik doğrulama** ekranında; mevcut **Kullanıcılar**, **Ayarlar**, **Sağlayıcılar** ve **E-posta** sekmelerinin yanında yeni sekmeler var.

## Kullanıcılar — daha zengin liste ve kullanıcı ayrıntı çekmecesi

**Kullanıcılar** tablosu artık her şeyi tek bakışta gösteriyor:

- **Kopyalanabilir UID** — herhangi bir kullanıcının ID'sini tek tıkla alın
- **Telefon** numarası
- **E-posta doğrulandı** durumu
- **Oluşturulma** tarihi ve hesap durumu

Bir kullanıcının tüm bilgilerini içeren **ayrıntı çekmecesini** açmak için herhangi bir satıra tıklayın:

- Kullanıcı UID'si, e-posta doğrulama durumu, telefon ve telefon doğrulaması, durum
- **Oluşturulma** ve **son giriş** zaman damgaları
- **Etkin oturum sayısı** ve kullanıcının **giriş sağlayıcıları** (e-posta ve Google veya GitHub gibi bağlı OAuth kimlikleri)
- Tek tıkla işlemler: **Düzenle**, **Parola belirle**, **Parola kurtarma gönder**, **Doğrulama e-postası gönder**, **MFA kaydını zorunlu kıl** ve **Kullanıcıyı sil**
- Kullanıcının kendi **oturum listesi**; oturum bazında **Sonlandır** ve **Tüm oturumlardan çıkış yap** seçenekleriyle

## Oturumlar — kimin giriş yaptığını görün ve denetleyin

Yeni **Oturumlar** sekmesi, projedeki **tüm kullanıcıların tüm etkin oturumlarını** listeler: kullanıcı, IP adresi, **konum**, kullanılan istemciler ve başlangıç / son erişim zamanları. **Herhangi bir oturumu** anında sonlandırabilirsiniz.

Bunu gerçekten işe yarar kılmak için:

- **Gerçek istemci IP'leri** — SDK ile giriş ve kayıt artık son kullanıcının gerçek IP'sini kimlik doğrulama sunucusuna iletiyor; oturumlar dahili bir servis adresi yerine asıl istemci adresini kaydediyor.
- **Coğrafi konum** — her oturuma IP'sinden yaklaşık olarak çıkarılan bir **Şehir, Ülke** bilgisi eklenir (özel adresler `internal` olarak gösterilir). Bu sürümden sonra oluşturulan yeni oturumlar gerçek IP ve konumları gösterir.

## MFA — çok faktörlü kimlik doğrulama yönetimi

Yeni **MFA** sekmesi, kayıtlı bir faktörü (doğrulama uygulaması / güvenlik anahtarı) olan tüm kullanıcıları faktör türü ve kayıt tarihiyle listeler. Buradan şunları yapabilirsiniz:

- Kullanıcının MFA'sını sıfırlamak için **bir faktörü kaldırmak** (bir sonraki girişte yeniden kaydolur)
- Ayrıntı çekmecesinden herhangi bir kullanıcı için **MFA kaydını zorunlu kılmak** — bir sonraki girişinde doğrulama uygulaması kurması istenir

## Politikalar — kaba kuvvet koruması ve parola kuralları

Yeni **Politikalar** sekmesi güvenlik politikasını doğrudan projenize yazar:

- **Kaba kuvvet / kilitleme** — korumayı açın ve azami hatalı giriş sayısını, bekleme artışlarını, azami beklemeyi ve kalıcı kilitlemeyi ayarlayın
- **Parola politikası** — asgari uzunluk, zorunlu karakter sınıfları (büyük harf, küçük harf, rakam, özel), **parola geçmişi** (kaç eski parolanın hatırlanacağı) ve gün cinsinden **geçerlilik süresi**

## Kullanım kolaylığı

- Kullanıcı ayrıntı paneli artık üst gezinme çubuğunun üzerinde doğru katmanlanan gerçek bir katman olarak açılıyor.

Herhangi bir projede **Kimlik doğrulama → Oturumlar**'ı açın, başka bir cihazdan giriş yapın ve oturumun konumuyla birlikte belirdiğini izleyin. Ardından **Sonlandır** veya **Tüm oturumlardan çıkış yap** seçeneğini deneyin.
