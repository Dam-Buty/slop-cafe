# Demo Clicker

Jeu de démo de slop-cafe : remplir une tasse de café, une goutte par clic. Il sert à deux choses :

- **prouver toute la chaîne** : déploiement depuis la CI, événements, leaderboard, objectif communautaire et générique, vérifiés par un test de bout en bout (`e2e/`) ;
- **servir de base au repo modèle** [`Slop-Cafe/slop-template`](https://github.com/Slop-Cafe/slop-template) : ce dossier est autonome (son propre `package.json`, ses scripts, son workflow) et n'utilise que des chemins relatifs.

## Le jeu

- Un bouton, un compteur : chaque clic verse une goutte.
- `milestone` à 10 et 50 gouttes (`drops-10`, `drops-50`).
- À 100 gouttes, la tasse est pleine : `game_completed { duration_s }` (temps entre la première et la dernière goutte), plus l'événement custom `x.cup_filled { drops, duration_s }`.
- L'écran de fin affiche le classement « Plus rapides » et le générique (`Slop.credits()`).
- La sauvegarde reste dans le navigateur (`localStorage`) et s'exporte ou s'importe en JSON.

Les événements, le leaderboard (`fastest`) et l'objectif communautaire (`cups`, 1 000 tasses) sont déclarés dans [`public/slop.json`](public/slop.json).

## Jouer en local

Prérequis : Node 24.

```sh
npm install
npm run dev
```

`npm run dev` sert le jeu sur http://localhost:5173 et envoie `/sdk.js` et `/api` vers un backend slop-cafe : `SLOP_CAFE_URL` s'il est défini, sinon `http://localhost:3000` (lancez `npm run dev` à la racine du repo slop-cafe). Hors de `/play/:slug/b/:hash/`, le jeu donne lui-même au SDK le slug lu dans `slop.json` et un hash de build factice (`0000000`). Le backend accepte ces événements même si le slop n'existe pas chez lui : ils servent juste à vérifier que tout part.

| Commande | Rôle |
|---|---|
| `npm run dev` | serveur de développement Vite |
| `npm run build` | typecheck, puis build statique dans `dist/` |
| `npm run typecheck` | vérification TypeScript |
| `npm test` | tests unitaires (`node --test`, sans dépendance) |
| `npm run commits` | affiche le `commits.json` du repo |

## Structure

```
index.html              inclut /sdk.js (seul chemin absolu, servi par le backend) et src/main.ts
public/slop.json        manifeste du build : événements custom, leaderboards, objectifs
src/game.ts             règles du jeu et format de sauvegarde, sans DOM (testé dans game.test.ts)
src/main.ts             la page : rendu, sauvegarde, SDK, écran de fin
src/slop.d.ts           types du SDK (window.Slop)
scripts/commits.mjs     commits.json depuis git log, co-auteurs compris
scripts/deploy.sh       archive + commits.json + appel de l'endpoint de déploiement
.github/workflows/      workflow de déploiement (exemple : il ne tourne pas dans le repo slop-cafe)
e2e/                    test de bout en bout, propre au repo slop-cafe (à ne pas copier dans le modèle)
```

## Conventions slop-cafe

- **Chemins relatifs uniquement** : le build est servi sous `/play/:slug/b/:hash/`. `base: './'` dans [`vite.config.ts`](vite.config.ts) s'en charge pour les assets ; dans le code, écrivez `./slop.json`, jamais `/slop.json`. Seules exceptions : `/sdk.js` et `/api/…`, servis par le backend à la racine.
- **Le SDK** : `index.html` charge `/sdk.js`, puis `main.ts` appelle `Slop.init()`. Le jeu doit tourner sans lui (`window.Slop?.…`) : un backend en panne ne doit jamais casser une partie.
- **Sauvegarde exportable** : les builds changent souvent et cassent les sauvegardes, ce sont les joueurs qui écrivent les convertisseurs. `SAVE_VERSION` dans `game.ts` porte le format ; `importSave` est l'endroit où convertir les anciennes versions.
- **Classements** : seuls les joueurs connectés avec Discord y figurent. Le bouton « Se connecter avec Discord » appelle `Slop.login()`, qui rattache ensuite l'historique anonyme au compte.

## Déploiement

Le workflow [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) ne part pas tout seul : on le lance à la main (**Actions** > **Déploiement** > **Run workflow**), et pour l'instant seul un admin du repo le peut. Après avoir vérifié ce rôle, il fait :

1. checkout avec `fetch-depth: 0` : tout l'historique, pour le générique ;
2. `npm ci`, `npm test`, `npm run build` → `dist/` ;
3. [`scripts/deploy.sh`](scripts/deploy.sh) : `node scripts/commits.mjs > commits.json`, `tar -czf build.tgz -C dist .`, puis `POST ${SLOP_CAFE_URL}/api/slops/<slug>/builds` avec `Authorization: Bearer $DEPLOY_TOKEN`, `hash` (le SHA du commit), `archive`, `commits` et `notes` (le sujet du dernier commit).

Rien à configurer par repo :

- le **slug** est le nom du repo (`github.event.repository.name`) ;
- le secret **`DEPLOY_TOKEN`** et la variable **`SLOP_CAFE_URL`** sont définis une fois pour toutes sur l'organisation Slop-Cafe (les repos doivent être publics pour y accéder sur le plan GitHub Free).

Relancer le workflow sur un commit déjà déployé n'est pas une erreur : le backend répond 409 (les URL de build sont immuables) et le script s'arrête là.

Pour déployer à la main : `npm run build && SLOP_CAFE_URL=… DEPLOY_TOKEN=… SLUG=… scripts/deploy.sh`.

### Le générique

`scripts/commits.mjs` liste tous les commits hors merges, avec la date d'auteur et les co-auteurs lus dans les trailers `Co-Authored-By` (clé insensible à la casse). Les agents sont crédités par ces trailers : `Co-Authored-By: Claude <noreply@anthropic.com>`. Le backend ne garde que les commits postérieurs à la création du slop, regroupe par e-mail et ne publie jamais les adresses.

## Test de bout en bout

Depuis la racine du repo slop-cafe :

```sh
npm ci
npm ci --prefix examples/demo-clicker
npx playwright install chromium
npm run test:e2e
```

Le test (`e2e/demo.e2e.ts`) démarre le vrai backend avec des bases dans un dossier temporaire et DeepSeek doublé au niveau HTTP. Il copie le jeu dans un repo git neuf comme s'il était créé depuis le modèle (seul le slug change, le commit initial est antérieur au slop), le déploie comme le workflow (`npm run build`, puis `scripts/deploy.sh`), et joue jusqu'à 100 gouttes dans Chromium avec un membre connecté. Il vérifie ensuite :

- le build courant, ses notes, et qu'un second déploiement du même commit passe ;
- les crédits (un appel DeepSeek par intervenant, l'agent marqué comme tel, l'auteur du commit initial absent, aucune adresse e-mail), dans l'API, dans le `slop.json` servi et sur l'écran de fin ;
- les événements dans `events.db` (`session_start`, les deux `milestone`, `game_completed`, `x.cup_filled`), rattachés au membre et au build ;
- le leaderboard `fastest`, l'objectif `cups` et la lecture brute `GET /api/events` ;
- l'export, l'import et la persistance de la sauvegarde.
