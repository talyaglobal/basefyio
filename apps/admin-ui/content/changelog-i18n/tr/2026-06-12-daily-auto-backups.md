---
date: 2026-06-12
slug: daily-auto-backups
title: "7 gün saklanan günlük otomatik yedekler"
kind: feature
version: v2.3.1
summary: Her etkin proje artık günde bir kez otomatik olarak yedekleniyor. Son 7 günün yedekleri saklanır; daha eskiler otomatik temizlenir, böylece depolama şişmez.
---

## Otomatik günlük yedekler

Her etkin proje artık **03:00 UTC'de günlük yedek** alıyor — kurulum gerekmiyor:

- **Veritabanı** — proje veritabanınızın tam SQL dökümü
- **Kimlik doğrulama** — realm yapılandırması ve kullanıcılar
- **Proje yapılandırması** — üst veriler ve ayarlar

Depolama dosyaları yedeklere kopyalanmaz: zaten nesne depolamada duruyorlar ve bir yedeğin koruduğu asıl kayıp riski veritabanıdır.

## 7 günlük saklama

Otomatik yedekler **7 gün** saklanır, ardından otomatik olarak kaldırılır. Elle yapılan dışa aktarımların 24 saatlik ömrü aynen sürüyor. Depolamanız sınırlı kalır: her an proje başına yaklaşık 7 yedek.

## Panelden geri yükleme

Otomatik yedekler, **Yedekleme ve dışa aktarma → Cloud Backups** bölümünde elle yapılan dışa aktarımların yanında **Otomatik** rozetiyle görünür. Geri yükleme aynı şekilde çalışır:

- **Mevcut projeye** geri yükleyin (üzerine yazar) veya
- **Yeni bir proje olarak** geri yükleyin

Her yedekleme ve temizlik çalışması proje etkinlik günlüğüne kaydedilir.
