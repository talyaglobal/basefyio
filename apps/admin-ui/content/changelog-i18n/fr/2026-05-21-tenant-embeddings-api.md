---
date: 2026-05-21
slug: tenant-embeddings-api
title: "API Embeddings : intégrez la recherche sémantique et le RAG à votre application"
kind: feature
version: v1.1.1
summary: Activez pgvector sur la base de votre projet, stockez des embeddings via une simple API REST et ajoutez la recherche sémantique ou le RAG à votre application en quelques minutes.
---

Jusqu’ici, la recherche sémantique par IA que nous avions livrée se limitait au tableau de bord d’administration de basefyio : recherche dans votre historique SQL, vos schémas et vos journaux d’activité. Impossible de l’utiliser pour créer des fonctions d’IA dans **votre** application.

Cela change aujourd’hui.

## Quoi de neuf ?

Chaque projet basefyio peut désormais activer **pgvector** directement sur sa propre base et utiliser une nouvelle **API REST Embeddings** pour stocker, rechercher et gérer des embeddings vectoriels. Vous avez tout ce qu’il faut pour créer :

- **Recherche sémantique** — trouver du contenu par le sens et non par des mots-clés exacts
- **RAG (génération augmentée par récupération)** — fournir à un LLM le contexte pertinent avant qu’il réponde
- **Moteurs de recommandation** — faire remonter des éléments, articles ou produits similaires
- **FAQ / base de connaissances par IA** — associer les questions des utilisateurs à la meilleure réponse

Tout s’exécute sur la base PostgreSQL de votre projet. Ni base vectorielle externe, ni service tiers, ni facturation en plus.

---

## Comment l’activer

1. Ouvrez votre projet dans le tableau de bord
2. Cliquez sur **AI / Embeddings** dans la barre latérale
3. Activez l’interrupteur **pgvector** : cela crée l’extension `vector` et les tables d’embeddings dans votre base
4. (Facultatif) Saisissez une **clé d’API OpenAI** propre au projet, ou laissez vide pour utiliser la clé de la plateforme

C’est tout. Votre projet est prêt à recevoir des embeddings.

---

## Stocker des embeddings

Envoyez votre texte à l’API. basefyio génère automatiquement le vecteur avec le modèle `text-embedding-3-small` d’OpenAI.

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "content": "How do I reset my password?",
    "namespace": "faq",
    "metadata": { "category": "auth", "priority": "high" }
  }'
```

**Concepts clés :**

- **content** — le texte à vectoriser (8 000 caractères au maximum). C’est ce qui est converti en vecteur.
- **namespace** — un regroupement logique (par exemple `"faq"`, `"docs"`, `"products"`). Servez-vous-en pour partitionner vos embeddings et chercher dans un périmètre précis.
- **metadata** — n’importe quel objet JSON. Stocké avec l’embedding et renvoyé dans les résultats. Idéal pour filtrer, afficher ou renvoyer vers vos données sources.

Un contenu en double dans le même namespace est dédoublonné automatiquement : envoyer deux fois le même texte ne crée pas un second enregistrement.

### Stockage par lots

Stockez de nombreux éléments en un seul appel :

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings/batch \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "items": [
      { "content": "How do I reset my password?", "namespace": "faq" },
      { "content": "Where can I find my invoices?", "namespace": "faq" },
      { "content": "How to enable two-factor auth?", "namespace": "faq" }
    ]
  }'
```

---

## Rechercher des embeddings

C’est là que cela devient puissant. Cherchez par le **sens**, pas par mots-clés :

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings/search \
  -H "apikey: YOUR_ANON_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "forgot my password",
    "namespace": "faq",
    "limit": 5,
    "threshold": 0.5
  }'
```

La requête `"forgot my password"` correspond à `"How do I reset my password?"` alors qu’elles n’ont aucun mot exact en commun. Le système comprend qu’elles veulent dire la même chose.

**Réponse :**

```json
[
  {
    "id": "a1b2c3d4-...",
    "namespace": "faq",
    "content": "How do I reset my password?",
    "metadata": { "category": "auth", "priority": "high" },
    "distance": 0.18,
    "score": 0.82
  }
]
```

- **score** — de 0 à 1, plus il est élevé, plus c’est proche
- **distance** — distance cosinus, plus elle est faible, plus c’est proche
- **threshold** — ne renvoyer que les résultats plus proches que cette distance (0,5 par défaut)

### Rechercher depuis le navigateur

La recherche est accessible avec la **clé anon** : vous pouvez l’appeler directement depuis votre interface, sans aller-retour par un serveur. L’écriture (stockage/suppression) exige la **clé de service** ou le token d’un utilisateur authentifié.

---

## Construire un RAG avec cette API

Un flux RAG (génération augmentée par récupération) typique ressemble à ceci :

1. **Un utilisateur pose une question** dans la discussion ou la recherche de votre application
2. **Votre serveur appelle le point de terminaison de recherche** avec la question
3. **Les meilleurs résultats reviennent** : les extraits les plus pertinents
4. **Vous transmettez ces résultats à un LLM** (par exemple GPT-4, Claude) comme contexte avec la question
5. **Le LLM génère une réponse** ancrée dans vos vraies données

```js
// Step 1: Search for relevant context
const searchRes = await fetch('/rest/v1/embeddings/search', {
  method: 'POST',
  headers: { 'apikey': ANON_KEY, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: userQuestion, namespace: 'docs', limit: 5 }),
});
const results = await searchRes.json();

// Step 2: Build the prompt with context
const context = results.map(r => r.content).join('\n\n');
const prompt = `Answer the question based on the following context:

${context}

Question: ${userQuestion}`;

// Step 3: Send to your LLM of choice
const answer = await callYourLLM(prompt);
```

Voilà tout le pipeline RAG. Trois appels d’API, aucune infrastructure à gérer.

---

## Supprimer des embeddings

Supprimez des embeddings précis par leur ID :

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "ids": ["a1b2c3d4-...", "e5f6g7h8-..."] }'
```

Ou videz tout un namespace (clé de service requise) :

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings/namespace \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "namespace": "old-docs" }'
```

---

## Authentification et contrôle d’accès

| Action | clé anon | authentifié (JWT) | clé de service |
|--------|----------|-------------------|-------------|
| Rechercher | Oui | Oui | Oui |
| Stocker | Non | Oui | Oui |
| Supprimer par ID | Non | Oui | Oui |
| Supprimer un namespace | Non | Non | Oui |
| Vérifier l’état | Oui | Oui | Oui |

Utilisez la **clé anon** pour un accès en lecture seule depuis le navigateur. Utilisez la **clé de service** pour les opérations serveur qui écrivent ou suppriment des données.

---

## Détails techniques

- **Modèle d’embeddings :** `text-embedding-3-small` (OpenAI), 1536 dimensions
- **Type d’index :** HNSW (distance cosinus, m=16, ef_construction=64), recherche en moins de 10 ms
- **Stockage :** la base PostgreSQL de votre projet, sans service externe
- **Dédoublonnage :** empreinte SHA-256 du contenu par namespace ; un même texte n’est jamais vectorisé deux fois
- **Namespaces :** partitions logiques au sein d’un projet. Utilisez-les pour séparer FAQ, documentation, produits, etc.
- **Metadata :** colonne JSONB avec index GIN, interrogeable dans de futures versions

---

## Clé d’API par projet

Chaque projet peut avoir sa propre clé d’API OpenAI. Sinon, la clé de la plateforme est utilisée. C’est utile quand :

- Différents projets appartiennent à différents clients ou entités de facturation
- Vous voulez suivre les coûts OpenAI par projet
- Un projet a besoin d’une clé d’API de niveau supérieur avec de meilleures limites de cadence

Définissez-la depuis la page **AI / Embeddings** des paramètres du projet, ou via l’API d’administration :

```bash
curl -X POST https://your-api.basefyio.com/projects/YOUR_PROJECT_ID/embeddings/api-key \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{ "apiKey": "sk-..." }'
```

---

## Désactivation

Pour désactiver les embeddings d’un projet, coupez l’interrupteur sur la page **AI / Embeddings**. Les tables et les données sont conservées : rien n’est supprimé. Les appels d’API renvoient une erreur jusqu’à ce que vous réactiviez.

Aucun redéploiement. Aucune perte de données.
