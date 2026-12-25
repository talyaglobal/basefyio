---
date: 2026-07-07
slug: api-tokens-and-deactivate
title: "Tokens d’API, désactivation de projet, page Temps réel dédiée et Authentification renforcée"
kind: feature
version: v2.9.0
summary: Créez des tokens d’API à portée limitée pour que vos agents et scripts pilotent votre compte via l’API, désactivez des projets pour libérer une place dans votre offre sans perdre de données, gérez le temps réel depuis sa propre page et réparez un realm d’authentification défaillant en un clic.
---

## Tokens d’API : laissez vos agents piloter votre compte

**Compte → Tokens d’API** est une nouvelle page pour créer des
**tokens d’accès personnels à portée limitée** (`bf_pat_…`) qui permettent à un agent ou à un
script d’agir en votre nom via l’API REST, sans connexion au tableau de bord.

- **Portées fines.** N’accordez que ce dont le token a besoin : `projects:read`,
  `sql:run`, `storage:write`, `realtime:write`, `auth:read` et d’autres, regroupées
  par ressource, avec *tout sélectionner* en un clic.
- **Affiché une seule fois.** Le secret s’affiche une fois à la création, puis seul
  son préfixe est conservé : nous gardons une empreinte SHA-256, jamais le token.
- **Cycle de vie complet.** Renouvelez un token pour changer son secret, ou révoquez-le
  pour couper immédiatement l’accès d’un agent. Définissez une date d’expiration facultative pour les automatisations de courte durée.

La première surface ouverte aux tokens est celle des **liaisons temps réel** : un
agent muni d’un token avec `realtime:write` peut activer ou désactiver le temps
réel sur n’importe quelle table de vos projets. D’autres points de terminaison accepteront les tokens au fil du temps.

Un guide d’utilisation complet se trouve dans la documentation, sous **Tokens d’API**.

## Désactiver un projet : libérez une place sans supprimer de données

Besoin de place pour un nouveau projet sans être prêt à en supprimer un ancien ? **Désactivez-le**.

- **Gelé, pas perdu.** Un projet désactivé est fermé à l’utilisation, mais ses données,
  son authentification et son stockage sont conservés intacts.
- **Hors du quota de votre offre.** Les projets désactivés **ne comptent pas** dans la
  limite de projets de votre offre : la place libérée est immédiatement disponible
  pour un nouveau projet.
- **Réactivation en un clic.** Rétablissez-le à tout moment : la réactivation demande
  seulement une place de projet libre. Si vous êtes à la limite, nous vous invitons à
  changer d’offre, ou à supprimer ou désactiver d’abord un autre projet.
- **Conservation de 14 jours.** Laissé désactivé, un projet est définitivement supprimé
  après 14 jours. Les projets désactivés se trouvent sous **Désactivés** dans la barre
  latérale des projets, juste sous la corbeille.

Les projets actifs portent désormais un badge d’état **turquoise** ; les désactivés affichent un
badge **gris** neutre pour les distinguer d’un coup d’œil.

## Une page Temps réel dédiée

Le temps réel a quitté les paramètres pour sa **propre page de projet** : le choix des
tables et collections qui diffusent les événements de changement est désormais au premier plan, et il est
maintenant scriptable avec des tokens d’API et les clés de service du projet.

## Authentification renforcée

- **Réparation du realm en un clic.** Si le service d’authentification d’un projet se retrouve
  dans un mauvais état, la page Authentification affiche maintenant une erreur claire avec un bouton **Réparer l’authentification**
  qui provisionne un nouveau realm et y rattache le projet, sans ticket
  d’assistance.
- **Erreurs propres.** Les appels d’authentification vers un service injoignable renvoient désormais un
  502 net au lieu d’un 500 déroutant, et le tableau de bord reste réactif.
