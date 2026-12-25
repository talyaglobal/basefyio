---
date: 2026-06-08
slug: basefyio-rebrand
title: "Bienvenue chez basefyio : nous avons un nouveau nom"
kind: feature
version: v2.0.0
summary: Kolaybase devient basefyio. Nouveau nom, nouveau domaine, même plateforme backend puissante. Toutes les commandes CLI, les SDK et les API ont été mis à jour.
---

Nous sommes ravis d’annoncer que **Kolaybase devient basefyio**. Ce changement de marque reflète notre ambition : rendre le développement backend simple pour les développeurs du monde entier.

---

## Ce qui a changé

### Nouveau domaine

Tous les services se trouvent désormais sous **basefyio.com** :

- Tableau de bord : [app.basefyio.com](https://app.basefyio.com)
- API : [api.basefyio.com](https://api.basefyio.com)
- Site web : [basefyio.com](https://basefyio.com)

### Nouvelle commande CLI

La commande CLI est passée de `kb` à `basefyio` (ou `bf` en abrégé) :

```bash
basefyio login
basefyio init
basefyio link
basefyio status
basefyio db push
```

### Nouveau paquet SDK

Le SDK JavaScript/TypeScript a été renommé :

```bash
npm install basefyio-js
```

```typescript
import { basefyioClient } from 'basefyio-js';

const client = new basefyioClient({
  projectId: 'your-project-id',
  anonKey: 'your-anon-key',
});
```

### Variables d’environnement mises à jour

Tous les préfixes des variables d’environnement sont passés de `KOLAYBASE_*` à `BASEFYIO_*` :

| Avant | Après |
|--------|-------|
| `KOLAYBASE_API_URL` | `BASEFYIO_API_URL` |
| `KOLAYBASE_ANON_KEY` | `BASEFYIO_ANON_KEY` |
| `KOLAYBASE_SERVICE_KEY` | `BASEFYIO_SERVICE_KEY` |
| `KOLAYBASE_PROJECT_ID` | `BASEFYIO_PROJECT_ID` |
| `KOLAYBASE_DATABASE_URL` | `BASEFYIO_DATABASE_URL` |

---

## Ce qui n’a pas changé

- **Vos données** : toutes les bases de données, tous les buckets de stockage et tous les realms d’authentification sont intacts
- **Vos clés d’API** : les clés existantes continuent de fonctionner
- **Les fonctionnalités de base** : tout fonctionne exactement comme avant, sous un nouveau nom

---

## Guide de migration

1. **Mettez à jour la CLI** : exécutez `npm install -g basefyio-cli`
2. **Mettez à jour le SDK** : remplacez `kolaybase-js` par `basefyio-js` dans votre `package.json`
3. **Mettez à jour les variables d’environnement** : renommez les variables `KOLAYBASE_*` en `BASEFYIO_*`
4. **Mettez à jour les imports** : `KolaybaseClient` devient `basefyioClient`
5. **Mettez à jour vos favoris** : le tableau de bord est désormais à `app.basefyio.com`
