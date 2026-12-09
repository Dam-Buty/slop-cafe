# Faire un jeu pour slop-cafe

Chaque semaine, une prémisse ridicule (« vider un trou noir à la petite cuillère ») devient un jeu incrémental jouable dans le navigateur. La communauté discute game design et mécaniques sur Discord, des agents en tirent des specs et du code, et le build évolue au fil de la semaine. Le plaisir est dans ce qui sort de là : des mécaniques que personne n'avait prévues, et voir sa suggestion devenir une feature. Et si une prémisse prend bien, rien n'empêche de la faire vivre au-delà de sa semaine, voire d'en faire un vrai jeu.

Ce document est la référence pour les repos de jeux : conventions, SDK, manifeste `slop.json`, crédits et déploiement. Le backend (ce repo) ne contient aucun code propre à un jeu : tout ce qu'un jeu veut de lui (classements, objectifs communautaires, générique) passe par ces conventions.

## Un repo par slop

- Un repo **public** par slop dans l'organisation [Slop-Cafe](https://github.com/Slop-Cafe), **nommé d'après le slug** : `Slop-Cafe/empty-a-black-hole`. Le workflow de déploiement lit le slug dans le nom du repo, il n'y a rien à configurer par repo.
- Créé depuis le repo modèle [`Slop-Cafe/slop-template`](https://github.com/Slop-Cafe/slop-template) : un jeu minimal (une jauge à remplir en cliquant) qui fait déjà tout ce que slop-cafe attend, en Vite + TypeScript sans framework. Il contient le SDK branché, un classement, un objectif communautaire, le générique, la sauvegarde exportable, le workflow de déploiement, et un [`AGENTS.md`](https://github.com/Slop-Cafe/slop-template/blob/main/AGENTS.md) (repris par `CLAUDE.md`) pour les agents qui développent le jeu. Son [README](https://github.com/Slop-Cafe/slop-template#readme) détaille les fichiers et les commandes ; ce document-ci décrit les règles du côté du backend.
- Publics parce que sur le plan GitHub Free, le secret d'organisation `DEPLOY_TOKEN` et la variable `SLOP_CAFE_URL` ne sont pas accessibles aux repos privés. Leur mise en place, une fois pour toutes, est dans [SETUP.md](SETUP.md#8-lorganisation-github-slop-cafe).

Le slug : lettres minuscules, chiffres et tirets, 64 caractères au plus, sans tiret au début ni à la fin (`empty-a-black-hole`).

## Checklist « nouveau slop »

### Avec `GITHUB_TOKEN` (le cas normal)

1. Sur Discord, avec le rôle admin : `/slop new slug:<slug> title:… premise:…`. Le bot crée la catégorie et ses salons, épingle la prémisse dans `game-design`, enregistre le slop, puis, en arrière-plan :
   - crée `Slop-Cafe/<slug>` depuis `Slop-Cafe/slop-template`, en **public**, avec la prémisse pour description ;
   - attend que la copie du modèle soit faite (quelques secondes), puis remplace `<slug>` par le slug dans `public/slop.json` et le committe sur `main` (« Slop <slug> : le manifeste prend son nom »).

   Ce commit déclenche le workflow de déploiement : le build arrive dans `last-build`, et le jeu est jouable à `https://slop-cafe.lazone.at/play/<slug>`. Les votes se passent dans `votes`.
2. Lancer le product owner ([`/product-owner.md`](https://slop-cafe.lazone.at/product-owner.md)) : il remplit `SPEC.md` et crée les premières issues, avec leurs dépendances. Dès que le slop est actif, [`/contributor.md`](https://slop-cafe.lazone.at/contributor.md) envoie les contributeurs sur son repo, et les mainteneurs relisent leurs PR selon le contrat de merge de [`/maintainer.md`](https://slop-cafe.lazone.at/maintainer.md). Point d'entrée de tous les agents : [`/agents.md`](https://slop-cafe.lazone.at/agents.md) (voir [AGENTS.md](AGENTS.md)).

C'est tout. Quelques détails :

- **Le premier run du workflow échoue, et c'est normal.** Le commit initial de la copie du modèle déclenche lui aussi le workflow de déploiement, avec un `slop.json` qui contient encore `<slug>` : `scripts/deploy.sh` refuse l'envoi. Le run suivant, celui du commit du manifeste, passe. Une croix rouge dans l'onglet **Actions** du nouveau repo ne mérite donc pas d'enquête.
- **Un repo existant n'est jamais touché.** Si `Slop-Cafe/<slug>` existe déjà, le backend le laisse tel quel (et le note dans ses logs).
- **L'option `repo` de `/slop new`** enregistre un autre repo que `https://github.com/Slop-Cafe/<slug>`. Dans ce cas, rien n'est créé : ce repo-là est à votre charge.
- **Si GitHub est en panne** (ou le jeton expiré), `/slop new` réussit quand même : une ligne `ERROR [github] Could not create the game repository (…)` apparaît dans les logs, avec l'étape et le statut HTTP. Créez alors le repo à la main, comme ci-dessous. Le jeton se met en place dans [SETUP.md](SETUP.md#le-jeton-github-github_token).

### Sans jeton (repli manuel)

1. Créer `Slop-Cafe/<slug>` depuis `Slop-Cafe/slop-template` (**Use this template** > **Create a new repository**), en **public**, avec le slug pour nom.
2. Remplacer `<slug>` par le slug dans `public/slop.json` (champ `slop`). Sinon `scripts/deploy.sh` refuse l'envoi : le slug du manifeste doit être le nom du repo.
3. Sur Discord, avec le rôle admin : `/slop new slug:<slug> title:… premise:…`. Le bot crée la catégorie et ses salons (`game-design`, `last-build`, `votes`, `logbook`), et épingle la prémisse dans `game-design`. L'option `repo` est facultative : sans elle, c'est `https://github.com/Slop-Cafe/<slug>` qui est enregistré.
4. Lancer le workflow **Déploiement** (**Actions** > **Déploiement** > **Run workflow**, admin du repo) : il déploie le build de `main`, et le bot l'annonce dans `last-build`. Le jeu est jouable à `https://slop-cafe.lazone.at/play/<slug>`.
5. Lancer le product owner, comme ci-dessus.

L'ordre compte : le backend refuse (404) le déploiement d'un slop qu'il ne connaît pas encore, donc `/slop new` avant le premier déploiement. (Avec le jeton, l'ordre est garanti : le repo n'est créé qu'après l'enregistrement du slop.)

## Conventions d'un build

- **Un dossier statique** avec `index.html` et `slop.json` à sa racine. Pas de serveur : seulement des fichiers.
- **Chemins relatifs uniquement.** Le build est servi sous `/play/<slug>/b/<hash>/`, et chaque build garde son URL pour toujours. Avec Vite, `base: './'` s'en charge pour les assets ; dans le code, écrivez `./slop.json`, jamais `/slop.json`. Seules exceptions : `/sdk.js` et `/api/…`, servis par le backend à la racine.
- **Le jeu inclut `/sdk.js` et appelle `Slop.init()`** (voir ci-dessous).
- **Le jeu tourne sans le SDK.** Appelez-le en `window.Slop?.…` : un backend en panne ou un bloqueur de scripts ne doit jamais empêcher de jouer.
- **La sauvegarde reste dans le navigateur** (`localStorage`). Le backend ne stocke aucune sauvegarde.
- **La sauvegarde s'exporte et s'importe en JSON.** Les builds changent souvent et cassent les sauvegardes : ce sont les joueurs qui écriront les convertisseurs. Mettez un numéro de version dans le format, et un seul endroit où convertir les anciennes versions à l'import (`SAVE_VERSION` et `importSave` dans `src/game.ts` du modèle).
- **La sauvegarde se branche sur la barre slop-cafe** avec `Slop.registerSave()` (voir « La barre slop-cafe »).
- **Les classements sont réservés aux joueurs connectés avec Discord.** Proposez un bouton « Se connecter avec Discord » qui appelle `Slop.login()`.

## Le SDK

Un petit script sans dépendance, servi par le backend en `/sdk.js`, qui installe `window.Slop`. Il ne casse jamais le jeu : toutes les erreurs réseau sont avalées, seules les erreurs de développement (type d'événement inconnu, payload trop gros) donnent un `console.warn`.

```html
<script src="/sdk.js"></script>
```

```js
await Slop.init();                                  // lit slop et build dans l'URL, envoie session_start, démarre le heartbeat
Slop.event('milestone', { name: 'cuillere-100' });
Slop.event('x.spoonful', { grams: 4.2e3 });
Slop.player();                                      // { id, name?, connected }
const credits = await Slop.credits();               // le générique du slop
await Slop.flush();                                 // envoie la file tout de suite (écran de fin)
Slop.login();                                       // connexion Discord, puis retour sur la page
Slop.registerSave({ export, import, reset });       // la sauvegarde du jeu, pour la barre slop-cafe
```

| Méthode | Rôle |
|---|---|
| `init(options?)` | Démarre le SDK : déduit le slug et le hash de l'URL `/play/<slug>/b/<hash>/`, envoie `session_start`, lance le heartbeat et affiche la barre slop-cafe. Se résout quand l'identité du joueur est connue (3 s au plus), ne rejette jamais. Un second appel ne fait rien. Options pour jouer hors de `/play/…` : `{ slop, build, endpoint }` ; `{ bar: false }` pour se passer de la barre. |
| `event(type, payload?)` | Met un événement en file : type du tronc commun ou `x.…`, payload objet JSON de 4 Kio au plus. |
| `player()` | Le joueur courant : `{ id, name?, connected }`. Identifiant Discord si connecté, sinon un identifiant anonyme (`anon_…`), stable et commun à tous les slops (`localStorage`). |
| `credits()` | Le générique du slop (voir « Crédits »), `[]` s'il n'est pas disponible. |
| `flush()` | Envoie la file sans attendre. Ne rejette jamais. |
| `login()` | Redirige vers la connexion Discord, puis revient sur la page. L'historique anonyme du joueur est rattaché à son compte : ses parties d'avant comptent. |
| `registerSave(handlers)` | Branche la sauvegarde du jeu sur la barre : `{ export, import, reset }` (voir ci-dessous). Avant ou après `init()` ; un second appel remplace le premier. |

Les événements partent par lots (après 5 s, ou dès 20 en file), et par `sendBeacon` quand la page se ferme ou passe en arrière-plan. Un heartbeat compte le temps de jeu, onglet visible seulement, toutes les 30 s. En cas de panne réseau, les événements restent en file et l'envoi est retenté.

### La barre slop-cafe

Au-dessus de chaque build, `init()` affiche une fine barre, la même pour tous les jeux, sans rien à coder de plus que `registerSave()`. Elle se replie en un petit onglet dans le coin (le choix est retenu pour tous les slops) ; dépliée, elle pousse la page de 34 px (`padding-top` sur `<html>`).

- **Mises à jour** : la barre compare le build au build courant du slop (au chargement, toutes les 10 min, et sur le bouton). Sur un ancien build, un lien « Nouvelle version → » mène à `/play/<slug>`. La sauvegarde suit d'un build à l'autre (même `localStorage`), sauf si son format a changé : d'où l'export.
- **Sauvegarde** : Exporter, Importer et Réinitialiser appellent les fonctions données à `registerSave()`. Sans elles, les boutons restent grisés. La barre ne lit jamais `localStorage` elle-même : chaque jeu connaît ses clés et son format.

  ```ts
  Slop.registerSave({
    export: () => exportSave(state),                       // le texte du fichier téléchargé
    import: (text) => { state = importSave(text); save(); render(); }, // lève une Error lisible si le fichier est refusé
    reset: () => { state = newGame(); save(); render(); }, // la barre a déjà demandé confirmation
  });
  ```

  Le message d'une erreur levée par `import` s'affiche tel quel dans la barre : « Import impossible : version 9 inconnue ».
- **Historique** : une fenêtre avec les événements du joueur dans ce build, ou dans tous les builds du slop groupés par build : temps de jeu, sessions, succès (`milestone`, `score`, `game_completed`, les plus récents) et le nombre de chaque événement custom, avec la `description` du manifeste. Les anciens builds ont un lien pour y rejouer. Elle lit `GET /api/slops/<slug>/me/activity`.

La barre est un second script, `/sdk-bar.js`, chargé par le SDK : `/sdk.js` reste léger. Elle vit dans un shadow DOM, si bien que le CSS du jeu et le sien ne se croisent pas, et comme le SDK elle ne casse jamais le jeu. Évitez de placer des contrôles importants en `position: fixed` tout en haut de la page : la barre passe par-dessus.

En développement, hors de `/play/…` et sans options, le SDK prévient une fois en console et n'envoie rien. Le modèle passe lui-même le slug de `slop.json` et un hash factice (`0000000`) à `init()` (tant que `slop.json` contient `<slug>`, il tourne hors ligne et n'envoie rien), et `vite dev` relaie `/sdk.js` et `/api` vers `SLOP_CAFE_URL` (`SLOP_CAFE_URL=https://slop-cafe.lazone.at npm run dev`), ou vers `http://localhost:3000` sans elle (un backend lancé avec `npm run dev` dans ce repo).

## Les événements

Un événement : un `type`, un `payload` JSON libre, plus ce que le SDK ajoute (slop, build, joueur, horodatage).

**Tronc commun.** Les mêmes pour tous les jeux, pour qu'un joueur ait un historique sur tous les slops et qu'un agent puisse lire n'importe quel jeu sans connaître son schéma :

| Type | Payload | Envoyé par |
|---|---|---|
| `session_start` | | le SDK, à `init()` |
| `heartbeat` | temps joué | le SDK, périodiquement |
| `milestone` | `{ name, value? }` : un palier de progression | le jeu |
| `game_completed` | `{ duration_s }` | le jeu, à la fin d'une partie |
| `score` | `{ name, value }` | le jeu |

**Événements custom.** Libres, préfixés `x.` (`x.spoonful`, `x.black_hole_emptied`), et déclarés dans le manifeste. Pas de signature ni d'anti-triche : le hash du build et l'identité du joueur suffisent pour distinguer un bug d'une triche, et la triche fait partie du folklore.

## Le manifeste `slop.json`

Livré à la racine de chaque build, il déclare les événements custom, les classements et les objectifs communautaires. Le backend les calcule à partir du journal d'événements, sans code propre au jeu.

```json
{
  "slop": "empty-a-black-hole",
  "events": {
    "x.spoonful": {
      "description": "Une cuillerée de trou noir retirée",
      "payload": { "grams": "number" }
    },
    "x.black_hole_emptied": {
      "description": "Le trou noir est vide",
      "payload": { "spoonfuls": "number" }
    }
  },
  "leaderboards": [
    { "id": "fastest", "title": "Plus rapides", "event": "game_completed", "field": "duration_s", "order": "asc" },
    { "id": "grams", "title": "Grammes de néant", "event": "x.spoonful", "field": "grams", "order": "desc", "aggregate": "sum" }
  ],
  "community_goals": [
    { "id": "total-grams", "title": "Masse retirée par la commu", "event": "x.spoonful", "field": "grams", "aggregate": "sum", "target": 1e30 }
  ]
}
```

| Champ | Contenu |
|---|---|
| `slop` | le slug. Doit être égal au slug sur lequel on déploie, sinon le déploiement est refusé. |
| `events` | les événements custom, par type `x.…` : `description` (lue par les agents d'analyse) et `payload`, les champs et leur type (`number`, `string`, `boolean`). |
| `leaderboards` | `id`, `title`, `event` (un type du tronc commun ou `x.…`), `field`, `order` (`asc` : le plus petit d'abord, un temps ; `desc` : le plus grand d'abord), `aggregate`. |
| `community_goals` | `id`, `title`, `event`, `field`, `aggregate`, `target` : tout le monde contribue au même nombre jusqu'à la cible. |

Agrégats :

- **classements** : `best` par défaut (meilleure valeur d'un joueur selon `order`), `sum` (somme du champ sur ses événements), `count` (nombre d'événements, `field` ignoré). Les ex aequo partagent le rang ;
- **objectifs** : `sum`, `max`, `min` sur le champ, `count` (nombre d'événements), `distinct_players` (nombre de joueurs). `field` est obligatoire sauf pour `count` et `distinct_players`.

Règles vérifiées au déploiement : identifiants `[a-z0-9-]`, 64 caractères au plus, uniques dans le manifeste ; `field` est une clé ou un chemin pointé (`stats.grams`) ; `target` positif. Seules les valeurs numériques JSON comptent dans les calculs. Les clés inconnues sont conservées.

**Le manifeste servi est enrichi.** `GET /play/<slug>/b/<hash>/slop.json` renvoie le manifeste du build plus un champ `credits`, le générique (voir ci-dessous) : le jeu peut l'afficher sur son écran de fin.

### Lire les résultats

| Route | Contenu |
|---|---|
| `GET /api/slops/<slug>/leaderboards/<id>?build=&limit=` | un classement, tous builds confondus ou pour un build, 10 lignes par défaut (100 au plus). |
| `GET /api/slops/<slug>/goals` | la progression des objectifs communautaires. |
| `GET /api/slops/<slug>/me/activity?anon_id=` | l'historique du joueur, groupé par build (celui de la barre). Un joueur connecté reçoit le sien, anonymes rattachés compris ; sinon `anon_id` (l'identifiant du SDK) est obligatoire. |
| `GET /api/slops/<slug>/credits` | le générique. |
| `GET /api/slops/<slug>` | le slop, ses builds et le manifeste courant. |

Le bot poste aussi l'état des objectifs dans `last-build` chaque jour à 17 h UTC, et `/leaderboard slug:<slug> [id]` affiche un classement dans Discord.

### Le journal de bord (`logbook`)

Le salon `logbook` du slop raconte l'histoire du jeu, une ligne par événement, en direct :

- **chaque build déployé**, avec son lien ;
- **chaque objectif communautaire atteint**, au moment où sa valeur franchit `target` : une seule fois par objectif (un build suivant qui relève la cible peut le faire atteindre à nouveau) ;
- **chaque joueur connecté qui termine le jeu** (`game_completed`), une fois par joueur et par slop. Les joueurs anonymes ne sont pas annoncés, ni les `milestone` ;
- **chaque issue ouverte** et **chaque PR mergée** sur le repo du jeu (webhook d'organisation, voir [SETUP.md](SETUP.md#le-webhook-du-journal-de-bord-github_webhook_secret)). Une PR fermée sans merge n'y apparaît pas.

Côté jeu, rien à faire de plus : il suffit d'envoyer `game_completed` et de déclarer ses `community_goals`.

## Les crédits et `commits.json`

Chaque jeu a un générique, compilé à partir des commits faits depuis la création du slop. Pour chaque intervenant, DeepSeek lit la prémisse et ses messages de commit, et lui invente un titre de poste dans l'esprit du jeu (« Cheffe de rayon des cuillères », avec une phrase sur sa contribution).

**`commits.json`**, envoyé par la CI avec chaque build, produit depuis `git log` par `scripts/commits.mjs` du modèle :

```json
[
  {
    "sha": "4f2a9e9…",
    "author_name": "Dam",
    "author_email": "dam@example.com",
    "date": "2026-12-09T14:03:00+01:00",
    "message": "Ajoute la cuillère à soupe\n\nCo-Authored-By: Claude <noreply@anthropic.com>",
    "co_authors": [{ "name": "Claude", "email": "noreply@anthropic.com" }]
  }
]
```

- `date` est la date d'auteur ISO 8601 (`git log --format=%aI`), `message` le message complet. `co_authors` est facultatif : s'il manque, le backend lit les trailers `Co-Authored-By: Nom <e-mail>` du message.
- Un `commits.json` mal formé fait échouer le déploiement (400), pour ne pas finir avec un générique vide sans le savoir. Absent, il vaut `[]`.
- Le clone de la CI doit avoir **tout l'historique** (`fetch-depth: 0`) : sur un clone superficiel, le script prévient et le générique perd les commits anciens. Les commits de merge sont exclus.

**Ce qu'en fait le backend :**

- il ne garde que les commits datés d'après la création du slop, et les accumule d'un déploiement à l'autre ;
- il regroupe par e-mail : un co-auteur est crédité sur le commit au même titre que l'auteur ;
- **les agents sont crédités** et marqués comme tels (`kind: "agent"`) : ajoutez le trailer `Co-Authored-By: Claude <noreply@anthropic.com>` (ou celui de votre agent) aux commits qu'ils ont écrits ;
- les titres sont calculés en arrière-plan après le déploiement, qui n'attend pas. Sans DeepSeek, ou s'il est injoignable, le titre est « Contributeur·ice » et on retente au déploiement suivant ;
- **les e-mails ne sont jamais publiés** : ni dans l'API, ni dans le manifeste servi.

Format exposé (dans `slop.json` servi, `GET /api/slops/<slug>/credits` et `Slop.credits()`), le plus de commits d'abord :

```json
[
  { "name": "Dam", "kind": "human", "job_title": "Cheffe de rayon des cuillères", "blurb": "A prouvé qu'une cuillère à café suffit, avec de la patience.", "commits": 42 },
  { "name": "Claude", "kind": "agent", "job_title": "Ingénieur en horizon des événements", "blurb": "A écrit tout ce qui tombe dedans.", "commits": 87 }
]
```

Tant que rien n'est calculé, le générique est `[]` : prévoyez un message d'attente sur l'écran de fin.

## Le déploiement

Le workflow du modèle construit le jeu et l'envoie au backend. Il ne part pas tout seul : on le lance à la main, et pour l'instant seul un admin du repo le peut (sa première étape vérifie le rôle de la personne qui l'a lancé et arrête les autres).

### L'endpoint

`POST ${SLOP_CAFE_URL}/api/slops/<slug>/builds`, en `multipart/form-data`, avec `Authorization: Bearer <DEPLOY_TOKEN>` :

| Champ | Contenu |
|---|---|
| `hash` | identifiant du build, en général le SHA du commit : 7 à 64 caractères hexadécimaux minuscules. |
| `archive` | le build en `.tar.gz`, `index.html` et `slop.json` à la racine : `tar -czf build.tgz -C dist .` |
| `commits` | `commits.json`, en fichier ou en texte. |
| `notes` | facultatif, les notes de version postées sur Discord (le sujet du dernier commit), 1 500 caractères au plus. |

| Réponse | Sens |
|---|---|
| 201 | déployé : c'est le nouveau build courant, annoncé dans `last-build`. |
| 400 | archive invalide (chemin absolu, `..`, lien…), manifeste invalide (`slop` différent du slug…), `commits.json` mal formé, hash invalide. Le message dit quoi. |
| 401 | `DEPLOY_TOKEN` absent ou faux. |
| 404 | slop inconnu : lancez `/slop new` d'abord. |
| 409 | ce hash est déjà déployé. Les URL de build sont immuables : ce n'est pas une erreur, le script s'arrête là. |
| 413 | trop gros : 64 Mio par requête, 256 Mio et 10 000 fichiers une fois l'archive extraite. |

Les anciens builds restent jouables à leur URL (`/play/<slug>/b/<hash>/`), ce qui aide les joueurs à récupérer leurs sauvegardes. `/play/<slug>` redirige vers le build courant.

### Le workflow

[`.github/workflows/deploy.yml`](https://github.com/Slop-Cafe/slop-template/blob/main/.github/workflows/deploy.yml) du modèle :

```yaml
name: Déploiement

on:
  workflow_dispatch:

permissions:
  contents: read

# One deploy at a time, in the order they were started.
concurrency:
  group: deploy
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      # Admins only, for now: workflow_dispatch alone lets anyone with write access run it.
      - name: Réservé aux admins
        env:
          GH_TOKEN: ${{ github.token }}
          ACTOR: ${{ github.triggering_actor }}
        run: |
          permission=$(gh api "repos/$GITHUB_REPOSITORY/collaborators/$ACTOR/permission" --jq .permission)
          if [ "$permission" != admin ]; then
            echo "::error::Déploiement réservé aux admins du repo ($ACTOR : $permission)."
            exit 1
          fi

      - uses: actions/checkout@v7
        with:
          # Full history: commits.json feeds the end credits.
          fetch-depth: 0

      - uses: actions/setup-node@v7
        with:
          node-version-file: .nvmrc
          cache: npm

      - run: npm ci
      - run: npm test
      - run: npm run build

      # Not in the template repository itself: the template is not a slop.
      - name: Déploiement sur slop-cafe
        if: github.event.repository.name != 'slop-template'
        run: scripts/deploy.sh
        env:
          SLOP_CAFE_URL: ${{ vars.SLOP_CAFE_URL }}
          DEPLOY_TOKEN: ${{ secrets.DEPLOY_TOKEN }}
          SLUG: ${{ github.event.repository.name }}
          HASH: ${{ github.sha }}
```

[`scripts/deploy.sh`](https://github.com/Slop-Cafe/slop-template/blob/main/scripts/deploy.sh) vérifie que `dist/index.html` et `dist/slop.json` existent, et que le slug de `slop.json` est bien `SLUG` (le nom du repo) : sinon il s'arrête avant l'envoi, en le disant. Il produit ensuite `commits.json` (`node scripts/commits.mjs`), fait l'archive, puis l'appel `curl` ci-dessus. Il traite un 409 comme un succès.

Dans le repo `slop-template` lui-même, le jeu est testé et construit, mais l'étape de déploiement est sautée : le modèle n'est pas un slop.

Rien à configurer par repo : le slug est le nom du repo, `DEPLOY_TOKEN` et `SLOP_CAFE_URL` viennent de l'organisation.

### Déployer à la main

Depuis le dossier du jeu, avec le jeton saisi sans écho :

```sh
npm run build
read -rs DEPLOY_TOKEN && export DEPLOY_TOKEN
SLOP_CAFE_URL=https://slop-cafe.lazone.at SLUG=<slug> scripts/deploy.sh
```

`HASH` (défaut : le SHA du commit courant), `NOTES` (défaut : son sujet) et `DIST_DIR` (défaut : `dist`) sont réglables de la même façon.

## Pour aller plus loin

- [`Slop-Cafe/slop-template`](https://github.com/Slop-Cafe/slop-template) : le point de départ de chaque jeu, son README et son `AGENTS.md`.
- [`examples/demo-clicker`](../examples/demo-clicker/README.md) : le jeu de démo dont le modèle est issu (un bouton, un compteur, un `game_completed` à 100 clics, un classement, un objectif, le générique), testé de bout en bout contre le vrai backend.
- [BRIEF.md](../BRIEF.md) : le cahier des charges du backend.
