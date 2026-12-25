---
date: 2026-05-11
slug: clean-duplicates
title: Nettoyez les lignes en double en un clic
kind: feature
version: v1.0.1
summary: Trouvez les enregistrements en double dans votre table, voyez combien seront supprimés et nettoyez-les en un clic.
---

Après des imports massifs, votre table peut se retrouver avec des enregistrements en double. La même adresse e-mail deux fois, le même code produit trois fois… Les nettoyer à la main est à la fois fastidieux et risqué.

Vous pouvez désormais le faire avec le bouton **Nettoyer les lignes en double** de l’éditeur de tables.

## Comment l’utiliser ?

1. **Quelles colonnes vérifier ?** Choisissez par exemple la colonne `email`. Les lignes ayant le même e-mail sont considérées comme des doublons. Vous pouvez aussi choisir plusieurs colonnes, comme `brand + product_code` ensemble.

2. **Comptez d’abord** : vous obtenez la réponse à « Combien de lignes seront supprimées ? » avant que quoi que ce soit ne soit retiré.

3. **Nettoyez** : confirmez, et les lignes en double sont supprimées. L’enregistrement le plus ancien de chaque groupe est conservé, les autres sont retirés.

## À savoir

- **Irréversible.** Les lignes supprimées ne peuvent pas être récupérées. Vérifiez toujours l’aperçu d’abord.
- **Très rapide.** Terminé en quelques secondes, même avec des millions de lignes.
- Si des lignes sont liées à d’autres tables (clé étrangère), le système vous avertit : vous devrez d’abord résoudre ces références.
