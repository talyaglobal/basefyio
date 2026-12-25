---
date: 2026-06-29
slug: auth-session-management
title: "Authentification et gestion des sessions complètes : une vraie console Utilisateurs"
kind: feature
version: v2.7.0
summary: "L’Authentification des projets est désormais une console d’identité complète : une liste d’utilisateurs enrichie avec un panneau de détail, les sessions actives de tout le realm avec révocation en un clic, la gestion de la MFA, des politiques configurables contre la force brute et pour les mots de passe, les numéros de téléphone et les vraies adresses IP des clients avec géolocalisation."
---

## Une vraie console d’identité pour chaque projet

L’**Authentification** des projets est passée d’une simple liste d’utilisateurs à une console d’identité complète, avec le niveau de gestion des sessions et des utilisateurs que l’on attend d’un fournisseur d’authentification hébergé. Tout se trouve sur l’écran **Authentification** de votre projet, avec de nouveaux onglets à côté des existants **Utilisateurs**, **Paramètres**, **Fournisseurs** et **E-mail**.

## Utilisateurs : liste enrichie et panneau de détail par utilisateur

La table **Utilisateurs** montre désormais tout d’un coup d’œil :

- **UID copiable** : récupérez l’ID de n’importe quel utilisateur en un clic
- Numéro de **téléphone**
- État **E-mail confirmé**
- Date de **création** et état du compte

Cliquez sur une ligne pour ouvrir un **panneau de détail** avec le tableau complet d’un utilisateur :

- UID, état de confirmation de l’e-mail, téléphone et vérification du téléphone, état
- Horodatages de **création** et de **dernière connexion**
- **Nombre de sessions actives** et **fournisseurs de connexion** de l’utilisateur (e-mail et identités OAuth liées comme Google ou GitHub)
- Actions en un clic : **Modifier**, **Définir le mot de passe**, **Envoyer la récupération du mot de passe**, **Envoyer l’e-mail de vérification**, **Exiger l’inscription à la MFA** et **Supprimer l’utilisateur**
- La **liste des sessions** de l’utilisateur, avec **Révoquer** par session et **Se déconnecter de toutes les sessions**

## Sessions : voyez et contrôlez qui est connecté

Un nouvel onglet **Sessions** liste **toutes les sessions actives de tous les utilisateurs** du projet, avec l’utilisateur, l’adresse IP, le **lieu**, les clients utilisés et les heures de début et de dernier accès. Vous pouvez **révoquer n’importe quelle session** instantanément.

Pour que ce soit vraiment utile :

- **Vraies IP des clients** : la connexion et l’inscription par SDK transmettent désormais l’IP réelle de l’utilisateur final au serveur d’authentification, si bien que les sessions enregistrent l’adresse réelle du client plutôt qu’une adresse de service interne.
- **Géolocalisation** : chaque session est annotée d’une **Ville, Pays** estimés à partir de son IP (les adresses privées sont affichées comme `internal`). Les nouvelles sessions créées après cette version afficheront les vraies IP et les lieux.

## MFA : gestion de l’authentification à plusieurs facteurs

Un nouvel onglet **MFA** liste les utilisateurs ayant un facteur enregistré (application d’authentification / clé de sécurité), avec le type de facteur et la date d’inscription. Vous pouvez y :

- **Retirer un facteur** pour réinitialiser la MFA d’un utilisateur (il se réinscrira à la prochaine connexion)
- **Exiger l’inscription à la MFA** pour n’importe quel utilisateur depuis son panneau de détail : il sera invité à configurer une application d’authentification à sa prochaine connexion

## Politiques : protection contre la force brute et règles de mot de passe

Un nouvel onglet **Politiques** écrit la politique de sécurité directement dans votre projet :

- **Force brute / blocage** : activez la protection et réglez le nombre maximal d’échecs de connexion, les paliers d’attente, l’attente maximale et le blocage permanent
- **Politique de mot de passe** : longueur minimale, classes de caractères requises (majuscule, minuscule, chiffre, caractère spécial), **historique des mots de passe** (combien d’anciens mots de passe sont mémorisés) et **expiration** en jours

## Confort d’usage

- Le panneau de détail utilisateur s’ouvre désormais comme une véritable surcouche, correctement placée au-dessus de la navigation supérieure.

Ouvrez **Authentification → Sessions** dans un projet, connectez-vous depuis un autre appareil et regardez la session apparaître, avec son lieu. Essayez ensuite **Révoquer** ou **Se déconnecter de toutes les sessions**.
