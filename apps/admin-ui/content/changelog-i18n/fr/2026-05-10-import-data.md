---
date: 2026-05-10
slug: import-data-wizard
title: Importez des fichiers CSV et Excel directement dans votre table
kind: feature
version: v1.0.0
summary: Glissez-déposez vos fichiers CSV ou Excel, associez les colonnes et importez. Sans SQL.
---

Plus besoin d’écrire du SQL pour importer un fichier CSV ou Excel dans votre table.

Cliquez sur le bouton **Importer des données** dans l’éditeur de tables, glissez-déposez votre fichier : nous nous chargeons du reste.

## Comment ça marche ?

1. **Choisissez votre fichier** : glissez-déposez des fichiers CSV, TSV ou Excel. Plusieurs fichiers sont acceptés.

2. **Réglez les options** : les types de colonnes sont détectés automatiquement. Ajoutez à une table existante ou créez-en une nouvelle. Vous pouvez associer manuellement chaque colonne à sa destination.

3. **Lancez l’import** : suivez en temps réel le nombre de lignes écrites grâce à une barre de progression. Vous pouvez annuler à tout moment.

4. **Terminé !** Consultez la durée, le taux de réussite et la liste des lignes en échec.

## Que se passe-t-il si un enregistrement existe déjà ?

Si votre fichier contient des lignes en conflit avec des enregistrements existants de la table, trois options s’offrent à vous :

- **Ignorer** : conserver l’enregistrement existant, ignorer le nouveau
- **Écraser** : mettre à jour avec les nouvelles données
- **Lever une erreur** : arrêter l’opération en cas de conflit

## Les gros fichiers ne posent pas de problème

Même des fichiers de plusieurs centaines de mégaoctets s’importent sans difficulté. Les lignes en échec sont écrites dans un fichier de rapport séparé : téléchargez-le pour voir pourquoi elles ont été rejetées.
