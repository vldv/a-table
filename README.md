# À table

Managed Artefact privé pour garder les recettes du foyer, les structurer et choisir quoi cuisiner à partir d'une envie et du placard.

## Première version

- Bibliothèque partagée de recettes, avec ingrédients, étapes, temps, saison et tags.
- Assistant IA pour transformer un texte de recette en fiche structurée avant enregistrement.
- Recherche d'idées en langage naturel, limitée aux recettes enregistrées.
- État du placard volontairement léger : disponible, habituellement présent, à racheter ou inconnu.
- Export JSON pour garder les données portables.

## Développement local

```sh
npm ci
npm run dev
```

En développement, l'app utilise une petite base mémoire d'exemple et une session locale. Ce mode est désactivé dans l'image de production.

## Installation Managed Artefact

Le runtime fournit PostgreSQL dans `DATABASE_URL` et l'identité OpenID Connect via `MA_CORE_URL`, `MA_CORE_TOKEN` et `MA_APP_URL`. Le fournisseur de modèle doit être activé dans l'installation ; les appels passent par l'API de modèles du core et n'utilisent aucune clé embarquée.

Rôles à attribuer dans la console :

- `member` : consulter, demander des idées, mettre à jour le placard, exporter.
- `editor` : ajouter/supprimer des recettes (en plus de l'accès membre).

L'accès personnel Google ou autre dépend des fournisseurs d'identité autorisés sur l'installation Managed Artefact ; l'application ne contourne pas le fournisseur du core. Si l'installation ne le permet pas, l'authentification configurée par la plateforme reste le recours.
