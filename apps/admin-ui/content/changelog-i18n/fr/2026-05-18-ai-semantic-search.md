---
date: 2026-05-18
slug: ai-semantic-search
title: Recherche IA, RAG et suggestions intelligentes
kind: feature
version: v1.1.0
summary: Vous pouvez désormais explorer votre historique SQL, les schémas de vos tables et l’activité du projet en langage naturel. L’assistant IA comprend vraiment votre projet.
---

Jusqu’à présent, pour chercher dans votre historique SQL, il fallait vous rappeler exactement ce que vous aviez écrit. Une faute dans un nom de table, et rien ne sortait.

C’est fini.

## Qu’est-ce qui change ?

Trois grandes fonctionnalités lancées en même temps. Elles sont toutes liées et fonctionnent silencieusement en arrière-plan.

---

### 1. Recherche sémantique

Vous pouvez désormais chercher dans vos requêtes SQL, les schémas de vos tables et l’activité du projet **d’après le sens**.

Saisissez « enregistrements récents de la table users » : la recherche trouve `SELECT * FROM users ORDER BY created_at DESC`. Elle ne cherche pas une correspondance exacte des mots ; elle comprend ce que vous voulez dire.

**Que peut-on chercher ?**

- Toutes les requêtes SQL que vous avez exécutées
- La structure des tables de votre projet (chaque table est indexée comme un segment)
- L’historique d’activité du projet
- L’historique des retours et des problèmes

Tout est indexé automatiquement en arrière-plan. Il vous suffit de chercher.

---

### 2. RAG : l’assistant IA connaît désormais vraiment votre projet

Quand vous posez une question dans le chat IA, le système trouve maintenant automatiquement le contexte pertinent de votre projet et le transmet à l’IA.

Auparavant, l’assistant IA vous posait des questions générales sur votre schéma ou donnait des exemples génériques. Il peut maintenant dire des choses comme :

> « Vous avez déjà exécuté cette requête sur la table `orders` : `SELECT status, COUNT(*) FROM orders GROUP BY status`. D’après ce modèle, je vous suggère… »

Vous n’avez rien à faire. L’IA tire automatiquement le contexte de votre historique et de votre schéma.

**Comment ça marche ?**

Vous saisissez votre question → le système trouve le contenu le plus pertinent (schéma de vos tables, requêtes récentes, schémas d’erreurs) → il le transmet à l’IA comme contexte → l’IA s’appuie sur ce contexte pour répondre.

Tout ce processus prend 300 à 500 ms. Vous ne le remarquerez pas, mais la qualité des réponses s’est nettement améliorée.

---

### 3. Suggestions de requêtes intelligentes

Après avoir exécuté une requête dans l’éditeur SQL, vous verrez apparaître des « requêtes similaires ».

- **Requêtes similaires du même projet** : si vous avez déjà écrit quelque chose de proche, cela s’affiche
- **Modèles issus d’autres projets de votre équipe** : si un autre projet a une structure de table similaire et qu’une requête comparable y a été écrite, vous pouvez voir ce modèle

Tout repose sur la similarité cosinus : la correspondance se fait sur « cela se ressemble », et non sur les mots exacts.

---

## Pour les curieux de technique

Toutes ces fonctionnalités reposent sur **pgvector**. Dans votre base de données PostgreSQL, sans service séparé ni dépendance tierce payante.

- Modèle d’embeddings : `text-embedding-3-small` (OpenAI)
- Type d’index : HNSW (distance cosinus, m=16)
- Stratégie de recherche : hybride sémantique + mots-clés (pg_trgm), combinée par Reciprocal Rank Fusion
- Limite quotidienne de tokens : configurable (1M de tokens par jour par défaut)

Tout utilise votre clé d’API OpenAI. Aucun coût supplémentaire.

---

## Pour le moment

L’indexation s’exécute automatiquement : à partir d’aujourd’hui, chaque requête SQL exécutée et chaque table créée sont indexées automatiquement.

Pour les données existantes, vous pouvez lancer un rattrapage :

```bash
npm run embeddings:backfill:dry   # preview how much data exists first
npm run embeddings:backfill       # run it
```

Pour désactiver, une seule variable d’environnement suffit :

```
EMBEDDING_ENABLED=false
```

Tout continue de fonctionner normalement, seules les fonctionnalités d’IA sont désactivées.
