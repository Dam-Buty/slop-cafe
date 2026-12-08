# slop-cafe

Backend de slop-cafe, une communauté Discord qui fabrique chaque semaine un jeu incrémental (un « slop »), y joue, puis l'oublie. Un seul process TypeScript fait tourner :

- le bot Discord et ses automatisations ;
- le backend d'événements des jeux (journal, leaderboards, objectifs communautaires) ;
- le méta-backend communautaire (slops, channels, builds, membres) ;
- l'hébergement web (page d'accueil, builds jouables).

Le cahier des charges complet est dans [BRIEF.md](BRIEF.md), et le suivi des lots dans l'[issue #12](https://github.com/Dam-Buty/slop-cafe/issues/12).

## Lancer en local

Prérequis : Node 24 (`nvm use` lit `.nvmrc`).

```sh
npm install
npm run dev          # http://localhost:3000, rechargement à chaud
curl localhost:3000/health
```

Aucune variable d'environnement n'est nécessaire en développement : les secrets prennent des valeurs de dev, et le bot Discord, la connexion Discord et DeepSeek se désactivent avec un avertissement. Pour les activer, copiez `.env.example` en `.env` et remplissez-le (`.env` est lu au démarrage s'il existe).

| Commande | Rôle |
|---|---|
| `npm run dev` | serveur avec rechargement (tsx) |
| `npm test` | tests (vitest) |
| `npm run typecheck` | vérification TypeScript |
| `npm run lint` / `npm run format` | Biome : vérification / correction |
| `npm run build` puis `npm start` | build dans `dist/` et lancement en mode compilé |
| `npm run discord:register` | enregistre les commandes slash (L5) |

Les données (bases SQLite et builds des jeux) vont dans `DATA_DIR`, `./data` par défaut (gitignoré).

## Structure du code

```
src/
  index.ts        point d'entrée : config, serveur HTTP, puis bot Discord
  app.ts          racine de composition : services partagés, montage des routeurs
  config.ts       lecture et validation du .env
  db.ts           ouverture des bases SQLite et runner de migrations
  bus.ts          bus d'événements internes
  logger.ts       logger console
  contracts/      types et interfaces partagés entre modules (gelés après L0)
  testing/        doubles en mémoire et helpers de test
  community/      CommunityRepo sur community.db (L3)
  events/         EventStore, API événements, leaderboards, objectifs (L1)
  hosting/        déploiement des builds, /play, /api/slops (L3)
  credits/        crédits : commits et DeepSeek (L4)
  auth/           OAuth Discord, sessions, /api/me (L6)
  landing/        page d'accueil (L7)
  discord/        bot, commandes, automatisations (L5)
  sdk/            SDK client servi en /sdk.js (L2)
```

### Comment un module se branche

Chaque module expose une fabrique dans son `index.ts`, avec une signature fixée dans `src/contracts/modules.ts`. `app.ts` construit les services partagés (`config`, `logger`, `bus`, `db`, `community`, `events`), appelle chaque fabrique et monte les routeurs à la racine. Un lot implémente sa fabrique dans son dossier et ne touche jamais `app.ts`.

- Chaque routeur est un `new Hono<AppEnv>()` qui déclare ses chemins complets (`/api/events`…).
- `c.var.viewer` donne le visiteur courant (rempli par le middleware d'identité du module auth).
- Les handlers peuvent lever les erreurs de `contracts/errors.ts` (`NotFoundError`, `ValidationError`…) : le gestionnaire global les transforme en réponse JSON `{ error: { code, message } }` avec le bon statut.
- Les modules ne s'importent pas entre eux : ils communiquent par les contrats, le bus (`build.deployed`, `slop.created`, `slop.archived`) et les dépendances injectées par `app.ts` (`enrichManifest`, `stats`).
- En attendant L1 et L3, `createEventStore` et `createCommunityRepo` renvoient les doubles en mémoire de `src/testing/fakes.ts` : le serveur tourne, rien n'est persisté.

### Tests

`src/testing` fournit `createTestApp()`, `createTestServices()` (bases SQLite en mémoire, migrations appliquées, doubles en mémoire de `CommunityRepo` et `EventStore`) et `createTestConfig()`. Les tests vont à côté du code (`*.test.ts`). Pour un test qui a besoin d'un DOM, mettez `// @vitest-environment happy-dom` en tête de fichier.

### Migrations

Chaque module range ses migrations dans `src/<module>/migrations/`, nommées `NNN_description.<base>.sql`, où `<base>` vaut `community` ou `events` :

```
src/community/migrations/001_init.community.sql
src/events/migrations/001_init.events.sql
src/credits/migrations/001_cache.community.sql
```

La numérotation est **propre à chaque module**, si bien que deux lots en parallèle ne se marchent pas dessus. Au démarrage, les migrations en attente sont appliquées : le module `community` d'abord, puis les autres par ordre alphabétique, chacune dans sa transaction. Ne modifiez jamais une migration déjà appliquée : ajoutez-en une.

## Décisions

Choix faits pendant L0, là où le brief laissait la porte ouverte.

- **Node 24 et Hono 4.** Hono 5.0 est sorti le jour même de L0 : on reste sur la 4.13, stable, et on migrera plus tard.
- **Biome** pour le lint et le format (un seul outil, rapide). Il n'inspecte pas les fichiers Markdown.
- **Horodatage.** Les événements de jeu utilisent des millisecondes depuis l'epoch (`ts`, `received_at`) ; le méta-backend utilise des chaînes ISO 8601 UTC.
- **Joueurs anonymes.** Les identifiants générés par le SDK commencent par `anon_`. `EventStore` a une cinquième méthode, `linkAnonymousPlayer`, que le module auth appelle à la connexion : les leaderboards et agrégats comptent ensuite les événements passés de l'anonyme pour le membre.
- **`POST /api/events` accepte partiellement un lot** : les événements valides sont stockés, les invalides listés dans `rejected`. Un événement mal formé ne fait pas perdre tout le lot.
- **Leaderboards.** Agrégat `best` par défaut (meilleure valeur selon `order`), sinon `sum` ou `count`. Les ex aequo partagent le rang.
- **Objectifs communautaires.** Agrégats `sum`, `count`, `max`, `min` et `distinct_players`.
- **Statistiques partagées.** Le module events expose aussi un `StatsService` (leaderboards et objectifs), branché par `app.ts` sur la page d'accueil et le bot. Ces deux modules n'ont donc pas à refaire le calcul.
- **Repos des jeux.** Chaque slop a un repo public dans l'organisation [Slop-Cafe](https://github.com/Slop-Cafe), nommé d'après son slug et créé à la main depuis le modèle `Slop-Cafe/slop-template` (#14). `/slop new` prend l'URL du repo en option. Sa CI déploie avec le secret d'organisation `DEPLOY_TOKEN` et la variable `SLOP_CAFE_URL`. Les repos sont publics parce que, sur le plan Free, les secrets d'organisation ne sont pas accessibles aux repos privés. Aucun code de jeu ne vit ici, à part la démo de test `examples/demo-clicker/`.
- **Déploiement.** Le hash du build est fourni par la CI (en général le SHA du commit du jeu). Redéployer un hash existant renvoie 409, puisque les URL de build sont immuables.
- **Commits.** Dans `commits.json`, `co_authors` est optionnel : s'il manque, le backend lit les trailers `Co-Authored-By` du message.
- **`GET /api/slops`** liste tous les slops sauf les brouillons (`draft`).
- **Configuration.** En production, les secrets et toutes les variables Discord sont obligatoires. DeepSeek reste optionnel : sans clé, les crédits utilisent le titre de repli, comme le prévoit le brief.

### Événements (L1)

- **Rattachement des anonymes** : le premier rattachement d'un identifiant anonyme gagne. Un membre ne peut pas récupérer l'historique anonyme déjà rattaché à un autre, et seul un `anon_…` peut être rattaché à un identifiant Discord.
- **Validation de `POST /api/events`** : tronc commun uniquement, comme le prévoit le brief. Le joueur n'est pas comparé à la session (l'anti-triche est reporté), et le slop et le build ne sont pas vérifiés en base. Un `payload` absent vaut `{}`, les clés inconnues au premier niveau de l'événement sont ignorées.
- **Champs des leaderboards et objectifs** : une clé ou un chemin pointé (`stats.liters`) de caractères `[A-Za-z0-9_-]`. Seules les valeurs numériques JSON comptent (les chaînes et booléens sont ignorés).
- **Objectifs mal déclarés** : un objectif invalide (champ manquant pour `sum`…) est ignoré avec un avertissement, sans masquer les autres.
- **Leaderboards HTTP** : `limit` de 1 à 100, 10 par défaut. `GET /api/events` : `limit` de 1 à 1000, 100 par défaut.
