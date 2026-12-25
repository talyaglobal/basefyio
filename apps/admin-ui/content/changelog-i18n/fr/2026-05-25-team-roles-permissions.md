---
date: 2026-05-25
slug: team-roles-permissions
title: Rôles d’équipe et contrôle fin des autorisations
kind: feature
version: v1.2.0
summary: Les équipes ont désormais trois rôles (Propriétaire, Admin et Membre) avec une matrice d’autorisations entièrement personnalisable. Chaque propriétaire d’équipe peut définir exactement ce que les admins et les membres ont le droit de faire.
---

Gérer une équipe était autrefois tout ou rien. Vous étiez soit le Propriétaire avec le contrôle total, soit un Membre qui pouvait presque tout faire sauf gérer l’équipe elle-même. Cela posait un vrai problème : impossible de déléguer des responsabilités sans donner trop d’accès.

Cela change aujourd’hui.

## Quoi de neuf ?

### Trois rôles au lieu de deux

Chaque équipe a désormais trois rôles distincts :

- **Propriétaire** — Contrôle total. Le seul à pouvoir supprimer l’équipe, transférer la propriété ou modifier les autorisations des rôles.
- **Admin** — Un membre de confiance qui peut gérer le quotidien : inviter des personnes, connecter des intégrations, créer et supprimer des projets.
- **Membre** — Peut travailler dans les projets mais n’a pas d’accès d’administration par défaut.

Pour changer le rôle d’un membre, cliquez sur la liste des rôles à côté de son nom dans les paramètres de l’équipe.

---

### Matrice d’autorisations par équipe

C’est là toute la puissance. Chaque Propriétaire d’équipe dispose d’un panneau **Role Permissions** dans les paramètres de l’équipe : un tableau où activer précisément ce que chaque rôle peut faire.

Les autorisations sont regroupées en trois catégories :

**Paramètres de l’équipe**
- Renommer l’équipe
- Inviter et réinviter des membres
- Retirer des membres
- Gérer les intégrations (GitHub, Vercel)

**Projets**
- Créer des projets
- Supprimer des projets
- Restaurer des projets supprimés
- Déplacer des projets entre équipes

**Facturation**
- Voir la facturation et les factures
- Gérer les offres et les paiements

Chaque autorisation s’active indépendamment pour les rôles Admin et Membre. Le Propriétaire a toujours l’accès complet : cette colonne est verrouillée.

Après vos changements, appuyez sur **Save Changes** en bas à droite. Rien n’est enregistré tant que vous ne confirmez pas explicitement.

---

### Des valeurs par défaut sensées

Quand vous créez une équipe ou passez à cette version, les valeurs par défaut sont :

| Autorisation | Admin | Membre |
|---|---|---|
| Renommer l’équipe | ✓ | — |
| Inviter des membres | ✓ | — |
| Retirer des membres | ✓ | — |
| Gérer les intégrations | ✓ | — |
| Créer des projets | ✓ | ✓ |
| Supprimer des projets | ✓ | — |
| Restaurer des projets | ✓ | — |
| Déplacer des projets | ✓ | — |
| Voir la facturation | ✓ | — |
| Gérer la facturation | — | — |

Ce ne sont que des valeurs par défaut. Chaque Propriétaire d’équipe peut les adapter à sa façon de travailler.

---

### Ce que cela permet

Quelques cas concrets rendus possibles :

- **Indépendant avec des clients** : faites de votre client un Membre avec seulement « Créer des projets » activé. Il peut créer des projets sans toucher à la facturation ni aux intégrations.
- **Agence avec des développeurs** : promouvez les développeurs expérimentés Admin pour qu’ils invitent des membres et gèrent les intégrations, tout en gardant la facturation pour vous.
- **Équipe ouverte** : activez toutes les autorisations pour les Membres si vous faites confiance à tous de la même façon ; le système ne vous impose aucune hiérarchie.

---

### Contrôle d’accès aux intégrations

Auparavant, tout membre pouvait connecter ou déconnecter les intégrations GitHub et Vercel. Il arrivait ainsi que quelqu’un déconnecte par accident une intégration partagée.

Désormais, la gestion des intégrations respecte la matrice d’autorisations. Seuls les utilisateurs ayant « Gérer les intégrations » peuvent connecter ou déconnecter. Les autres peuvent toujours *utiliser* les intégrations connectées, sans pouvoir les modifier.

---

## Notes techniques

- Les autorisations sont stockées par équipe dans la base, et non globalement. Chaque équipe a sa propre configuration.
- La vérification a lieu côté serveur (l’API rejette les requêtes non autorisées) et côté interface (les boutons sont masqués pour les utilisateurs sans accès).
- Les équipes existantes reçoivent automatiquement les lignes d’autorisations par défaut lors de la migration de base : aucune configuration manuelle.
- Le rôle Propriétaire a toutes les autorisations de façon fixe et ne peut pas être restreint.
