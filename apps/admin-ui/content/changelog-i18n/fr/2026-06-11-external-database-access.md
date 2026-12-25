---
date: 2026-06-11
slug: external-database-access
title: "Accès externe à la base de données : connectez-vous avec pgAdmin, DBeaver et d’autres"
kind: feature
version: v2.2.0
summary: La base de données de votre projet est désormais accessible depuis n’importe quel client SQL externe. Utilisez pgAdmin, DBeaver, DataGrip, TablePlus ou psql pour parcourir, interroger et gérer directement vos données.
---

## Connectez-vous de partout

Chaque projet basefyio expose désormais sa base de données par un point d’accès externe avec pool de connexions. Vous pouvez donc utiliser votre outil de base de données préféré, sans passer par le tableau de bord basefyio pour chaque requête.

**Outils pris en charge :**

- **pgAdmin** : administration visuelle complète de votre base
- **DBeaver** : outil de base de données universel (gratuit et open source)
- **DataGrip** : IDE de base de données de JetBrains
- **TablePlus** : client de base de données moderne et léger
- **psql** : connexion depuis votre terminal
- **Tout client SQL** qui parle le protocole réseau PostgreSQL

---

## Comment se connecter

1. Ouvrez votre projet dans le tableau de bord basefyio
2. Allez dans **Connexion au projet** dans la barre latérale
3. Copiez les champs **Hôte**, **Port**, **Base de données**, **Utilisateur** et **Mot de passe**
4. Collez-les dans votre client de base de données

Ou copiez l’**URI de connexion** complète et collez-la directement : la plupart des outils acceptent l’import d’une URI.

---

## Améliorations de la page Connexion au projet

La page Connexion au projet comprend désormais :

- Un guide de connexion rapide **Outils externes** avec des instructions pas à pas pour pgAdmin et DBeaver
- Le **bon nom d’hôte externe** : les chaînes de connexion affichent désormais le point d’accès public et non les adresses internes
- La **gestion du mot de passe** : générez ou définissez un mot de passe de base de données personnalisé directement depuis le tableau de bord

---

## Nouvelle documentation

Un guide **[Accès externe à la base de données](/docs/connect)** est désormais disponible dans la documentation. Il traite :

- De la façon de trouver vos identifiants
- De la connexion depuis pgAdmin, DBeaver, DataGrip, TablePlus et le terminal
- De l’usage des chaînes de connexion avec les ORM Prisma et Drizzle
- Du comportement du pool de connexions
- Des bonnes pratiques de sécurité
