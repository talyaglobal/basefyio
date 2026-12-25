---
date: 2026-10-08
slug: project-costs
title: "Faturalandırma altında proje maliyetleri"
kind: feature
summary: Faturalandırma artık mevcut dönemi proje proje ayırıyor — işlem gücü, veritabanı depolaması, dosya depolaması, giden trafik ve API istekleri — güncel ve tahmini toplamlarla.
---

## Her projenin ne kadar tuttuğunu görün

**Faturalandırma → Proje maliyetleri**, mevcut faturalandırma döneminde her projenin kullanımının ne kadar ettiğini gösteren yeni bir bölüm:

- **İşlem gücü** — her proje bir işlem katmanına (Micro, Small, Medium, Large, XL) yerleştirilir ve etkin saat başına faturalandırılır. Paylaşımlı altyapıdaki projeler veritabanı boyutlarına göre boyutlandırılır; duraklatılmış projelerde işlem ücreti birikmez.
- **Veritabanı ve dosya depolaması** — GB-ay başına, projenin dönem içinde var olduğu süreyle orantılı.
- **Giden trafik ve API istekleri** — giden trafik GB başına ölçülür; API istekleri milyon başına sayılır ama şu anda işlem ücretine dahildir (oran sıfır).

Her proje kalemlerine açılır; alt bölüm dönemin **güncel** ve **tahmini** maliyetlerini, kalan günler için bir ilerleme çubuğuyla gösterir. **Kullanım ücretlerini göster**, rakamların arkasındaki saat, GB ve istek başına kesin oranları listeler.

Tutarlar standart kullanım ücretleriyle fiyatlanır. Planlar yine sabit aylık fiyatlarıyla faturalandırılır; döküm, o fiyatın arkasındaki kullanımın projeleriniz arasında nasıl dağıldığını gösterir.

### Perde arkasında

- Kullanım artık ekip bazında olduğu kadar **proje bazında** da ölçülüyor: API istekleri ve bant genişliği isteğin adını verdiği projeye yazılıyor, veritabanı boyutu altı saatte bir, dosya depolaması ise depolama taramasıyla proje başına ölçülüyor.
- Kullanım altındaki ekip düzeyinde **Database Size** göstergesi artık sıfırda kalmak yerine veritabanlarınızın gerçek boyutunu yansıtıyor.
