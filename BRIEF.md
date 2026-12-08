# Brief : backend slop-cafe

Ce brief s'adresse aux agents qui vont développer le backend de slop-cafe. Lisez-le en entier avant d'écrire du code.

## Le concept en deux minutes

Slop-cafe est une communauté Discord qui fabrique ses propres jeux incrémentaux, y joue, puis les oublie. Chaque semaine, un **slop** : une prémisse (« éteindre le soleil en commençant par cracher dessus »), des channels Discord où les joueurs discutent game design, mécaniques et progression, des agents qui en tirent des specs et développent, et un build jouable dans le navigateur qui évolue au fil de la semaine.

Les jeux sont volontairement « slop » : vite faits, consommés en une dizaine d'heures. Ce qui compte, c'est le processus collectif (voir sa suggestion devenir une mécanique), pas la qualité du jeu.

On démarre **petit et confidentiel**. Les problèmes de passage à l'échelle (sécurité des builds, anti-triche, modération) sont volontairement reportés. Ne sur-concevez pas.

Contexte complet de la réflexion : la page Notion « Brainrot Incremental Cafe » et sa sous-page « Synthèse : angles morts et décisions ».

## Ce que fait ce backend

Un seul process TypeScript qui fait quatre choses :

1. **Le bot et les automatisations Discord** : création des channels d'un slop, annonces de builds, leaderboards.
2. **Le backend d'événements** : tous les jeux y postent leurs événements (progression, achievements, fin de partie). Il sert aussi les leaderboards.
3. **Le méta-backend communautaire** : la liste des slops, leurs channels, leurs builds, les membres.
4. **L'hébergement web** : la page d'accueil et les builds jouables, chaque slop ayant son URL.

Ce qui n'est **pas** dans le périmètre : le code des jeux eux-mêmes (un repo par slop, ailleurs), et les agents de la communauté qui consolident les specs ou relisent les PR (ils viendront après et consommeront l'API de ce backend).

## Stack

- **TypeScript**, en mode strict.
- **Hono** pour le serveur HTTP, sur Node (`@hono/node-server`).
- **discord.js** pour le bot, dans le même process que le serveur.
- **SQLite** pour le méta-backend communautaire (`better-sqlite3`, mode WAL).
- **SQLite également pour les événements**, dans un fichier séparé. Voir la décision ci-dessous.
- **vitest** pour les tests.

Vérifiez la documentation à jour de chaque librairie avant de l'utiliser (Context7 si disponible) : ne vous fiez pas à votre mémoire pour les API.

### Décision : stockage des événements

L'intuition de départ était une base NoSQL. Le besoin réel est un journal en ajout seul (append-only) avec un payload JSON libre, puis des agrégations simples (leaderboards, totaux communautaires, taux d'abandon par palier). SQLite le couvre très bien avec une colonne JSON, `json_extract()` et des index sur expression, sans ajouter de service à opérer. MongoDB ou équivalent n'apporterait rien à cette échelle.

Règles :

- Les événements vivent dans `data/events.db`, séparé de `data/community.db`, pour pouvoir les migrer indépendamment.
- Tout accès aux événements passe par une interface `EventStore` (`append`, `query`, `leaderboard`, `aggregate`). Aucune requête SQL d'événements en dehors de son implémentation. Si le volume l'exige un jour, on remplacera l'implémentation (DuckDB, ClickHouse, Postgres) sans toucher au reste.

## Modèle de données

### Méta-backend (`community.db`)

À titre indicatif, à affiner :

- `slops` : `id`, `slug`, `title`, `premise`, `week` (ex. `2026-50`), `status` (`draft` | `active` | `archived`), `discord_category_id`, `repo_url`, `current_build_hash`, `created_at`.
- `slop_channels` : `slop_id`, `kind` (`game-design`, `scenario`, `mechanics`, `progression`, `playable-build`, `feedback`), `discord_channel_id`.
- `builds` : `slop_id`, `hash`, `deployed_at`, `manifest` (JSON), `notes`.
- `members` : `discord_user_id`, `username`, `avatar_url`, `created_at`.

Migrations versionnées et appliquées automatiquement au démarrage.

### Événements (`events.db`)

Un événement :

| Champ | Description |
|---|---|
| `id` | ULID, généré côté serveur |
| `slop` | slug du slop |
| `build` | hash du build qui a émis l'événement |
| `player` | `discord_user_id` si connecté, sinon un identifiant anonyme stable généré par le SDK (localStorage) |
| `type` | type d'événement |
| `ts` | timestamp client |
| `received_at` | timestamp serveur |
| `payload` | JSON libre |

**Tronc commun.** Ces types sont standards pour tous les jeux et documentés une fois pour toutes :

- `session_start`
- `heartbeat` : temps joué, envoyé périodiquement par le SDK
- `milestone` : `{ name, value? }`, un palier de progression
- `game_completed` : `{ duration_s }`
- `score` : `{ name, value }`

Grâce à ce tronc commun, un joueur a un historique sur tous les slops (méta-progression d'une semaine à l'autre), et un agent peut lire n'importe quel jeu sans connaître son schéma.

**Événements custom.** Libres, préfixés `x.` (ex. `x.sun_extinguished`). Chaque build les déclare dans son manifeste.

**Manifeste de build (`slop.json`)**, livré avec chaque build :

```json
{
  "slop": "put-out-the-sun",
  "events": {
    "x.sun_extinguished": { "description": "Le soleil est éteint", "payload": { "liters": "number" } }
  },
  "leaderboards": [
    { "id": "fastest", "title": "Plus rapide", "event": "game_completed", "field": "duration_s", "order": "asc" },
    { "id": "liters", "title": "Litres versés", "event": "x.sun_extinguished", "field": "liters", "order": "desc", "aggregate": "sum" }
  ],
  "community_goals": [
    { "id": "total-liters", "title": "Litres versés par la commu", "event": "x.sun_extinguished", "field": "liters", "aggregate": "sum", "target": 1e12 }
  ]
}
```

Les leaderboards et les objectifs communautaires sont **déclarés** dans le manifeste et calculés génériquement à partir du journal. Le backend ne contient aucun code propre à un jeu.

**Le manifeste servi est enrichi.** `GET /play/:slug/b/:hash/slop.json` renvoie le manifeste livré par le build, augmenté par le backend d'un champ `credits` (voir ci-dessous). Le jeu peut l'afficher sur son écran de fin.

## Les crédits

Chaque jeu a un générique, compilé à partir des commits faits depuis le début du slop. Pour chaque intervenant, un LLM lit la liste de ses commits et lui invente un titre de poste dans l'esprit du jeu (« Lead Spit Physicist », « Directeur artistique des flammes »).

Fonctionnement :

1. **Collecte.** Au déploiement, la CI du jeu envoie, avec l'archive du build, un `commits.json` produit par `git log` : `sha`, `author_name`, `author_email`, `date`, `message`, et les co-auteurs lus dans les trailers `Co-Authored-By`. Le backend ne garde que les commits postérieurs à la création du slop (`slops.created_at`).
2. **Regroupement.** Les commits sont regroupés par intervenant (clé : e-mail). Un co-auteur est crédité sur le commit au même titre que l'auteur. **Les agents sont crédités aussi** : un co-auteur comme `Claude <noreply@anthropic.com>` apparaît au générique, marqué comme agent.
3. **Titre de poste.** Pour chaque intervenant, un appel à **DeepSeek** reçoit la prémisse du slop et la liste de ses messages de commit, et renvoie du JSON : `{ "job_title": "...", "blurb": "..." }` (le blurb tient en une phrase). API compatible OpenAI (`https://api.deepseek.com/chat/completions`), modèle configurable par `DEEPSEEK_MODEL` (défaut `deepseek-flash`), en mode de sortie JSON. Vérifiez le modèle et les paramètres dans la doc DeepSeek à jour.
4. **Cache.** Le résultat est mis en cache par intervenant et par slop, avec une empreinte de son ensemble de commits. On ne rappelle DeepSeek que pour les intervenants qui ont de nouveaux commits.
5. **Asynchrone et non bloquant.** Le déploiement répond tout de suite. Les crédits sont calculés en arrière-plan. Si DeepSeek est injoignable ou que la clé manque, l'intervenant reçoit le titre « Contributeur·ice » et on retentera au déploiement suivant. Les crédits ne doivent jamais faire échouer un déploiement.

Format exposé (dans le manifeste servi et via `GET /api/slops/:slug/credits`) :

```json
"credits": [
  { "name": "Dam", "kind": "human", "job_title": "Lead Spit Physicist", "blurb": "A prouvé qu'on peut éteindre une étoile avec de la salive.", "commits": 42 },
  { "name": "Claude", "kind": "agent", "job_title": "Ingénieur hydraulique stellaire", "blurb": "A écrit tous les tuyaux.", "commits": 87 }
]
```

**Les e-mails ne sont jamais exposés** par l'API publique, seulement les noms. Rattacher un intervenant à un membre Discord est hors périmètre v1.

## API et routes

Indicatif :

- `GET /` : page d'accueil. Présente le concept en quelques lignes, lien d'invitation Discord (variable d'env), liste des slops actifs et passés avec leur lien de jeu. HTML rendu côté serveur (JSX Hono), sans framework front.
- `GET /play/:slug` : redirige vers le build courant, `/play/:slug/b/:hash/`.
- `GET /play/:slug/b/:hash/*` : sert les fichiers statiques du build. Les URL de build sont **immuables** : les anciens builds restent jouables, ce qui aide les joueurs à convertir leurs sauvegardes.
- `GET /sdk.js` : le SDK client.
- `POST /api/events` : reçoit un lot d'événements. Validation du tronc commun, taille de payload bornée, pas plus.
- `GET /api/slops`, `GET /api/slops/:slug` : méta-données, builds, manifeste courant.
- `GET /api/slops/:slug/leaderboards/:id?build=` : leaderboard, tous builds confondus ou pour un build donné.
- `GET /api/slops/:slug/goals` : progression des objectifs communautaires.
- `GET /api/events?slop=&type=&build=&since=` : lecture brute, pour les agents d'analyse. Protégée par token.
- `POST /api/slops/:slug/builds` : déploiement d'un build (archive tar.gz contenant le manifeste, plus `commits.json`), protégé par un token de déploiement. Appelé par la CI du repo du jeu. Extrait l'archive dans `data/builds/:slug/:hash/`, enregistre le build, met à jour le build courant, puis émet un événement interne `build.deployed` qui déclenche l'annonce Discord et le calcul des crédits.
- `GET /api/slops/:slug/credits` : le générique du slop.
- `GET /auth/discord`, `GET /auth/discord/callback`, `POST /auth/logout` : connexion Discord OAuth, cookie de session.

## Le SDK client (`/sdk.js`)

Un petit script sans dépendances, que chaque jeu inclut :

```js
Slop.init();                         // déduit slop et build de l'URL, démarre session_start + heartbeat
Slop.event('milestone', { name: 'palier-12' });
Slop.event('x.sun_extinguished', { liters: 3.2e9 });
Slop.player();                       // { id, name?, connected }
await Slop.credits();                // le générique du slop
```

- Il met les événements en file, les envoie par lots, et fait un `sendBeacon` à la fermeture de la page.
- Il ne doit jamais casser le jeu : toutes les erreurs réseau sont avalées.
- Un joueur non connecté peut jouer. Ses événements sont rattachés à son identifiant anonyme et ne figurent pas dans les leaderboards. S'il se connecte plus tard, on rattache son identifiant anonyme à son compte.

## Bot Discord

Commandes slash, réservées à un rôle admin pour la v1 :

- `/slop new slug:<slug> title:<titre> premise:<prémisse>` : crée la catégorie « Slop of the week 2026-50 · <titre> » et ses channels (`game-design`, `scenario`, `mechanics`, `progression`, `playable-build`, `feedback`), et l'enregistre en base. Le bot poste la prémisse épinglée dans `game-design`.
- `/slop archive slug:<slug>` : passe le slop en `archived` et rend sa catégorie en lecture seule.
- `/leaderboard slug:<slug> [id]` : affiche un leaderboard en embed (commande ouverte à tous).

Automatisations :

- À chaque déploiement de build, le bot poste dans `playable-build` le lien de jeu, le hash court et les notes du build.
- À la création d'un slop, puis une fois par jour, le bot poste l'état des objectifs communautaires.

Le bot doit tolérer qu'on supprime ou renomme des channels à la main dans Discord (ne pas planter, logguer).

## Conventions pour les jeux

Ces règles concernent les repos de jeux, mais le backend en dépend. Documentez-les dans `docs/GAMES.md` :

- Un build est un dossier statique avec un `index.html` et un `slop.json`, jouable depuis n'importe quel sous-chemin (chemins relatifs uniquement).
- Le jeu inclut `/sdk.js` et appelle `Slop.init()`.
- **Le jeu doit permettre d'exporter et d'importer sa sauvegarde en JSON.** Les builds changent souvent et cassent les saves : ce sont les joueurs qui écriront les convertisseurs.
- La sauvegarde reste dans le navigateur (localStorage). Le backend ne stocke pas les saves en v1.

## Documentation à produire

- `README.md` : ce qu'est slop-cafe, lancement en local, structure du code.
- `docs/SETUP.md` : guide pas à pas, pour quelqu'un qui ne l'a jamais fait :
  - créer le serveur Discord et le rôle admin ;
  - créer l'application et le bot sur le portail développeur Discord, choisir les intents et permissions nécessaires (le strict minimum, en justifiant chacune) ;
  - générer l'URL d'invitation du bot ;
  - configurer l'OAuth2 (redirect URI) ;
  - enregistrer les commandes slash ;
  - remplir le `.env` variable par variable, en disant où trouver chaque valeur.
- `docs/GAMES.md` : les conventions ci-dessus, le SDK, le format du manifeste, et un exemple de workflow GitHub Actions qui déploie un build avec son `commits.json`.
- `docs/DEPLOY.md` : déploiement sur lazone (voir ci-dessous).
- `.env.example` : toutes les variables, commentées. Au minimum : `DISCORD_TOKEN`, `DISCORD_APP_ID`, `DISCORD_GUILD_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_ADMIN_ROLE_ID`, `DISCORD_INVITE_URL`, `PUBLIC_URL`, `SESSION_SECRET`, `DEPLOY_TOKEN`, `API_READ_TOKEN`, `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`, `DATA_DIR`, `PORT`.

## Déploiement : première instance sur lazone

La première instance tourne sur le homelab lazone (hôte `poweredge`), derrière le Traefik déjà en place, sur **`https://slop-cafe.lazone.at`**.

- Un `Dockerfile` multi-stage (build TypeScript, puis image d'exécution Node slim). `better-sqlite3` est un module natif : vérifiez qu'il est compilé pour l'image finale.
- Un `docker-compose.yml` qui suit les conventions des autres services de lazone (voir `ayoka`) :

```yaml
services:
  slop-cafe:
    build: .
    restart: unless-stopped
    env_file:
      - path: .env
        required: true
    environment:
      - NODE_ENV=production
      - DATA_DIR=/app/data
      - PORT=3000
      - PUBLIC_URL=https://slop-cafe.lazone.at
    volumes:
      - slop-cafe-data:/app/data   # bases SQLite (+ -wal/-shm) et builds des jeux
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.slop-cafe.rule=Host(`slop-cafe.lazone.at`)"
      - "traefik.http.routers.slop-cafe.entrypoints=websecure"
      - "traefik.http.routers.slop-cafe.tls.certresolver=letsencrypt"
      - "traefik.http.services.slop-cafe.loadbalancer.server.port=3000"

volumes:
  slop-cafe-data:
```

- Un `deploy.sh` à la manière de `deploy-staging.sh` d'ayoka : il refuse de tourner ailleurs que sur `poweredge`, fait `git pull --ff-only`, `docker compose build`, puis `docker compose up -d --remove-orphans`.
- Les données vivent dans un volume nommé, jamais dans l'image.
- Le bot Discord tourne dans le même conteneur. Pas besoin de `network_mode: host`, il ne fait que des connexions sortantes.
- Avant le premier déploiement, vérifiez sur `poweredge` comment Traefik découvre les conteneurs (réseau partagé ou non). Le compose d'ayoka n'en déclare pas, celui de videoclub rejoint un réseau externe `traefik`. Alignez-vous sur ce qui fonctionne.

Docs en français. Code, identifiants et commentaires de code en anglais.

## Structure

Un dossier par module. Chaque module exporte son routeur Hono et ne touche pas aux fichiers des autres.

```
slop-cafe/
  src/
    index.ts            # démarre Hono + le bot
    app.ts              # monte les routeurs des modules
    config.ts           # lecture et validation du .env
    contracts/          # types et interfaces partagés (gelés après L0)
    bus.ts              # bus d'événements internes (build.deployed, slop.created…)
    community/          # accès community.db + migrations
    events/             # EventStore, implémentation SQLite, API événements, leaderboards
    hosting/            # déploiement des builds, routes /play
    credits/            # collecte des commits, appels DeepSeek, cache
    auth/               # OAuth Discord, sessions
    landing/            # page d'accueil
    discord/            # client, commandes, automatisations
    sdk/                # source du SDK client
  docs/
  data/                 # gitignoré : bases, builds
  Dockerfile
  docker-compose.yml
  deploy.sh
  .env.example
```

## Plan de travail

Le travail est découpé en lots, chacun suivi par une issue GitHub `[Lx]`. L'[issue de suivi #12](https://github.com/Dam-Buty/slop-cafe/issues/12) donne le graphe de dépendances et les règles pour travailler en parallèle.

**L0 · Fondations (bloquant, à faire seul et en premier).** Squelette Hono, config validée au boot, runner de migrations, `app.ts` qui monte un routeur vide par module, bus interne, vitest et CI GitHub Actions, `GET /health`. Surtout : les **contrats** dans `src/contracts/` (types `SlopEvent`, `Manifest`, `Credits`, interface `EventStore`, interface du dépôt communautaire, événements du bus, forme des réponses API). Une fois L0 mergé, les contrats sont gelés. Un lot qui doit les changer le signale dans son issue au lieu de les modifier en douce.

**Vague 1, en parallèle après L0.** Chaque lot possède son dossier et n'en sort pas :

| Lot | Dossier | Contenu |
|---|---|---|
| L1 | `src/events/` | `EventStore` SQLite, `POST /api/events`, lecture brute, leaderboards et objectifs depuis le manifeste |
| L2 | `src/sdk/` | SDK client, servi en `/sdk.js` |
| L3 | `src/hosting/`, `src/community/` | déploiement des builds, URL immuables, `/play`, dépôt communautaire |
| L4 | `src/credits/` | collecte des commits, DeepSeek, cache, `GET /api/slops/:slug/credits`, enrichissement du manifeste servi |
| L5 | `src/discord/` | bot, commandes slash, annonces de build et d'objectifs |
| L6 | `src/auth/` | OAuth Discord, sessions, rattachement de l'identifiant anonyme |
| L7 | `src/landing/` | page d'accueil |
| L8 | `Dockerfile`, `docker-compose.yml`, `deploy.sh`, `docs/DEPLOY.md` | conteneur et déploiement lazone |

Les lots communiquent uniquement par les contrats et le bus. Pour tester sans attendre les autres, chaque lot utilise des doubles (fakes) des interfaces dont il dépend.

**Vague 2, intégration :**

- **L9 · Jeu de démo de bout en bout** (après L1, L2, L3, L4) : un bouton, un compteur, un `game_completed` à 100 clics, un leaderboard, des crédits affichés en fin de partie, et un workflow de déploiement. Prouve toute la chaîne.
- **L10 · Docs et premier déploiement** (après tout le reste) : `SETUP.md` vérifié en le suivant réellement, `GAMES.md`, `.env.example` complet, mise en ligne sur `slop-cafe.lazone.at`.

Chaque lot se termine par des tests verts et une PR. Le serveur HTTP doit continuer à tourner si Discord ou DeepSeek sont injoignables.

## Ce qu'on ne fait pas maintenant

Reporté volontairement, ne pas implémenter :

- **Sandboxing des builds.** Les jeux sont servis depuis la même origine que l'API. C'est acceptable tant que la commu est petite et que seuls des admins déploient. Plus tard : sous-domaine dédié aux jeux.
- **Anti-triche.** Pas de signature des événements. Le hash du build et l'identité du joueur suffisent pour distinguer un bug d'une triche. La triche fait partie du folklore.
- **Agents communautaires** (consolidation des specs, sondages, revue de PR), élections de leads, multijoueur temps réel, stockage des saves côté serveur.

En cas de doute sur une question de périmètre : choisir la solution la plus simple qui laisse la porte ouverte, et la noter dans le README sous « Décisions ».
