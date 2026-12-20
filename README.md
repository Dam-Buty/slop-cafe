# slop-cafe

Slop-cafe est une communauté Discord qui invente chaque semaine un jeu incrémental à partir d'une prémisse ridicule, le construit ensemble et y joue. Vider un trou noir à la petite cuillère, par exemple.

## Le concept

Chaque semaine, un **slop** :

- **une prémisse**, lancée par `/slop new` sur Discord : le bot crée une catégorie et quatre salons (`game-design`, `last-build`, `votes`, `logbook`) et épingle la prémisse dans `game-design` ;
- **une discussion** : les joueurs parlent mécaniques, lore et progression dans `game-design`, racontent leurs parties dans `last-build` sous l'annonce du build, votent dans `votes` sur les sondages de l'agent du slop, et des agents en tirent des specs et du code ;
- **un build jouable dans le navigateur**, qui évolue au fil de la semaine. Chaque déploiement est annoncé sur Discord, et chaque version garde son URL ;
- **un journal de bord**, `logbook`, en lecture seule : le bot y écrit en direct l'histoire du jeu, builds, objectifs atteints, parties terminées, issues ouvertes et PR mergées sur son repo ;
- **des classements, des objectifs communautaires et un générique** où chaque intervenant, humain ou agent, reçoit un titre de poste inventé dans l'esprit du jeu.

Ce qui compte, c'est ce qui sort du processus collectif : des mécaniques que personne n'avait prévues, et voir sa suggestion devenir une feature. Si une prémisse prend bien dans la communauté, on peut la faire vivre au-delà de sa semaine, voire en faire un vrai jeu.

Ce repo est le **backend**. Un seul process TypeScript fait tourner :

- le bot Discord et ses automatisations ;
- le backend d'événements des jeux (journal, leaderboards, objectifs communautaires) ;
- le méta-backend communautaire (slops, channels, builds, membres) ;
- la lecture des salons des slops et les sondages, servis à l'agent du slop par son API ;
- l'hébergement web (page d'accueil, builds jouables), sur https://slop-cafe.lazone.at.

Les jeux, eux, vivent chacun dans un repo public de l'organisation [Slop-Cafe](https://github.com/Slop-Cafe), créé depuis le modèle [`Slop-Cafe/slop-template`](https://github.com/Slop-Cafe/slop-template) (voir [docs/GAMES.md](docs/GAMES.md)).

## Documentation

| Document | Pour |
|---|---|
| [docs/SETUP.md](docs/SETUP.md) | mettre en place une instance depuis zéro : serveur et bot Discord, OAuth2, `.env` variable par variable, clé DeepSeek, organisation GitHub, checklist de mise en ligne. |
| [docs/DEPLOY.md](docs/DEPLOY.md) | déployer, mettre à jour et sauvegarder l'instance de lazone (Docker, Traefik). |
| [docs/GAMES.md](docs/GAMES.md) | faire un jeu : conventions, SDK, manifeste `slop.json`, crédits, déploiement, checklist « nouveau slop ». |
| [docs/AGENT_API.md](docs/AGENT_API.md) | l'API de l'agent du slop : lire les discussions, lancer des sondages, lire les décisions. |
| [docs/AGENTS.md](docs/AGENTS.md) | les agents : trois rôles (contributor, maintainer, product owner), la page d'accueil `/agents.md` et les skills `/contributor.md`, `/maintainer.md`, `/product-owner.md`, `/slops.md`, `/claim`, le graphe de dépendances des issues, le contrat de merge. |
| [`.env.example`](.env.example) | toutes les variables de configuration, commentées. |
| [BRIEF.md](BRIEF.md) | le cahier des charges complet du backend. |

Le suivi des lots est dans l'[issue #12](https://github.com/Dam-Buty/slop-cafe/issues/12).

## Lancer en local

Prérequis : Node 24 (`nvm use` lit `.nvmrc`).

```sh
npm install
npm run dev          # http://localhost:3000, rechargement à chaud
curl localhost:3000/health
```

Aucune variable d'environnement n'est nécessaire en développement : les secrets prennent des valeurs de dev, et le bot Discord, la connexion Discord et DeepSeek se désactivent avec un avertissement. Pour les activer, copiez `.env.example` en `.env` et remplissez-le en suivant [docs/SETUP.md](docs/SETUP.md) (`.env` est lu au démarrage s'il existe). Pour développer, utilisez une application Discord et un serveur de test à vous : deux process connectés avec le même token de bot reçoivent tous les deux les commandes.

| Commande | Rôle |
|---|---|
| `npm run dev` | serveur avec rechargement (tsx) |
| `npm test` | tests (vitest) |
| `npm run typecheck` | vérification TypeScript |
| `npm run lint` / `npm run format` | Biome : vérification / correction |
| `npm run build` puis `npm start` | build dans `dist/` et lancement en mode compilé |
| `npm run discord:register` | enregistre les commandes slash (L5) |
| `npm run test:e2e` | test de bout en bout avec le jeu de démo (L9, voir [`examples/demo-clicker`](examples/demo-clicker/README.md)) |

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
  landing/        page d'accueil (L7), et les pages des agents /agents.md, /contributor.md, /maintainer.md, /product-owner.md, /slops.md
  discord/        bot, commandes, automatisations, lecture des salons et sondages (L5, #27)
  discussions/    messages, réactions, sondages et décisions ; API de l'agent (#27)
  github/         création du repo du jeu depuis le modèle (#31), webhook d'organisation pour le logbook (#38)
  sdk/            SDK client servi en /sdk.js, et la barre slop-cafe en /sdk-bar.js (L2)
docs/             SETUP.md, DEPLOY.md, GAMES.md, AGENT_API.md, AGENTS.md
examples/
  demo-clicker/   jeu de démo et test de bout en bout (L9), base du repo modèle
scripts/          outils de build (copie des migrations dans dist/)
data/             bases SQLite et builds des jeux (gitignoré, DATA_DIR)
Dockerfile, docker-compose.yml, deploy.sh   conteneur et déploiement lazone (L8)
```

### Comment un module se branche

Chaque module expose une fabrique dans son `index.ts`, avec une signature fixée dans `src/contracts/modules.ts`. `app.ts` construit les services partagés (`config`, `logger`, `bus`, `db`, `community`, `events`, `discussions`), appelle chaque fabrique et monte les routeurs à la racine. Un lot implémente sa fabrique dans son dossier et ne touche jamais `app.ts`.

- Chaque routeur est un `new Hono<AppEnv>()` qui déclare ses chemins complets (`/api/events`…).
- `c.var.viewer` donne le visiteur courant (rempli par le middleware d'identité du module auth).
- Les handlers peuvent lever les erreurs de `contracts/errors.ts` (`NotFoundError`, `ValidationError`…) : le gestionnaire global les transforme en réponse JSON `{ error: { code, message } }` avec le bon statut.
- Les modules ne s'importent pas entre eux : ils communiquent par les contrats, le bus (`build.deployed`, `slop.created`, `slop.archived`, `achievement.unlocked`, `issue.opened`, `pull_request.merged`) et les dépendances injectées par `app.ts` (`enrichManifest`, `stats`, `achievements`), et `index.ts` branche le bot sur l'API de l'agent (`setPollPublisher`).
- `createEventStore` (L1) et `createCommunityRepo` (L3) renvoient les implémentations SQLite. Les doubles en mémoire de `src/testing/fakes.ts` restent disponibles pour les tests.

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

### SDK client (L2)

- **Bundle généré et commité.** esbuild est une dépendance de dev : le bundle minifié est généré d'avance dans `src/sdk/bundle.generated.ts` (`npx tsx src/sdk/build.ts`) et servi tel quel en `GET /sdk.js`, sans outil de build à l'exécution. Un test échoue si ce fichier n'est plus à jour, un autre si le bundle dépasse 5 Ko (environ 4,6 Ko aujourd'hui).
- **Cache court.** `/sdk.js` est servi avec `Cache-Control: public, max-age=300` et un ETag : les jeux le chargent sans numéro de version, une correction doit donc arriver vite chez les joueurs.
- **Origine du backend.** Le SDK parle à l'origine d'où `/sdk.js` a été chargé. `Slop.init({ slop, build, endpoint })` permet de tester un jeu en local hors de `/play/:slug/b/:hash/`. Hors d'une telle URL et sans options, le SDK prévient une fois en console et n'envoie rien.
- **Envoi.** Les événements partent par lots après 5 s, ou dès 20 en file, en lots de 100 au plus. Le corps est envoyé en `text/plain` (requête « simple », sans préflight CORS), comme le ferait `sendBeacon`. En cas d'erreur réseau ou 5xx, les événements restent en file (1 000 au plus, les plus anciens sautent) et l'envoi est retenté avec un délai croissant jusqu'à 60 s. Un 4xx abandonne le lot.
- **Fermeture.** Au `pagehide` et quand l'onglet passe en arrière-plan (`visibilitychange`, le dernier moment fiable sur mobile), la file part par `sendBeacon`, en morceaux de 60 Kio au plus, avec repli sur `fetch` en `keepalive`.
- **Heartbeat.** Toutes les 30 s, seul le temps où la page est visible compte, en secondes entières, le reste étant reporté au suivant. Un heartbeat partiel part aussi à la fermeture.
- **Identité.** L'identifiant anonyme (`anon_` + 32 caractères hexadécimaux) est rangé en `localStorage` sous `slop-cafe.player`, commun à tous les slops : c'est ce qui permet la méta-progression. Sans `localStorage`, il vit en mémoire le temps de la page. `init()` interroge `GET /api/me` (3 s au plus) : un joueur connecté envoie ses événements sous son identifiant Discord. Le joueur est appliqué à l'envoi, si bien que les événements émis avant la réponse partent sous le bon identifiant.
- **`Slop.login()` et `Slop.flush()`.** En plus de l'API du brief : `login()` redirige vers `/auth/discord` avec `return_to` et `anon_id`, pour que L6 rattache l'historique anonyme ; `flush()` envoie la file tout de suite (utile sur un écran de fin).
- **La barre slop-cafe.** `init()` charge `/sdk-bar.js` (bundle séparé, même cache, budget de 20 Ko testé), qui affiche au-dessus du jeu la barre méta : mises à jour, sauvegarde par `Slop.registerSave()`, historique du joueur (`GET /api/slops/:slug/me/activity`, servi par L1 à partir de `EventStore.playerActivity`). Tout est dans un shadow DOM. `init({ bar: false })` s'en passe. Détails côté jeux dans [GAMES.md](docs/GAMES.md#la-barre-slop-cafe).
- **Erreurs des développeurs.** Un type inconnu, un payload qui n'est pas un objet ou qui dépasse 4 Ko est abandonné avec un `console.warn`. Rien ne lève jamais d'exception vers le jeu.

### Hébergement et dépôt communautaire (L3)

- **Déploiement.** `POST /api/slops/:slug/builds` en `multipart/form-data` (`hash`, `archive`, `commits` en fichier ou en texte, `notes`), 64 Mio au plus. L'archive est extraite dans un dossier temporaire à côté des builds du slop, le manifeste est validé, puis le dossier est renommé en `data/builds/:slug/:hash/` avant d'enregistrer le build et d'en faire le build courant. Une erreur ne laisse rien sur le disque ni en base. Les déploiements passent un par un (un seul process, un verrou en mémoire suffit).
- **Archives refusées en bloc** (400) : un chemin absolu, un segment `..`, une barre oblique inverse, un lien (symbolique ou physique) ou un fichier spécial. Le backend écrit lui-même chaque fichier, il n'utilise pas `tar.extract()`. Limites : 10 000 entrées et 256 Mio une fois extraite (413 au-delà). L'archive peut être gzippée ou non, et `index.html` et `slop.json` doivent être à sa racine (`tar -czf build.tgz -C dist .`).
- **Manifeste.** Validé au déploiement : `slop` égal au slug, types d'événements du tronc commun ou `x.…`, identifiants `[a-z0-9-]{1,64}` uniques, champ obligatoire sauf pour `count` (et `distinct_players` pour les objectifs), `target` positif. Les clés inconnues sont conservées.
- **`commits.json` mal formé** : 400, avant toute écriture. Le brief interdit que les crédits fassent échouer un déploiement ; ici c'est la requête de la CI qui est fausse, et mieux vaut le dire tout de suite qu'avoir un générique vide. Absent, il vaut `[]`.
- **Notes de build** : 1 500 caractères au plus, pour tenir dans un message Discord avec le lien.
- **Service des fichiers.** Seuls les builds enregistrés en base sont servis. `Cache-Control: public, max-age=31536000, immutable` sur les fichiers ; `/play/:slug` répond 302 en `no-store` ; `slop.json` est servi enrichi (crédits) en `no-cache`, puisque les crédits changent après chaque déploiement. Si l'enrichisseur lève une erreur, le manifeste part avec `credits: []`. `/play/:slug/b/:hash` et les sous-dossiers sans barre finale sont redirigés (301) vers la version avec barre, sans quoi les chemins relatifs du jeu cassent.
- **Brouillons.** Cachés de `GET /api/slops`, mais `GET /api/slops/:slug` et `/play/:slug` fonctionnent : on peut déployer et tester un slop avant de l'annoncer.

### Crédits (L4)

- **Calcul en arrière-plan.** Le module écoute `build.deployed` ; le déploiement n'attend pas. Les calculs passent un par un, si bien que deux déploiements rapprochés n'appellent pas DeepSeek deux fois pour le même intervenant. Tant que rien n'a été calculé, `GET /api/slops/:slug/credits` et le `slop.json` servi renvoient `credits: []`.
- **Les commits s'accumulent d'un déploiement à l'autre** (table `credit_commits`, clé `(slop, sha)`). Une CI qui clone en profondeur 1 ou n'envoie qu'une partie du `git log` ne réduit donc pas le générique. En contrepartie, un commit réécrit par un rebase reste crédité. Seuls les commits datés d'au moins `slops.created_at` comptent.
- **Intervenants.** La clé est l'e-mail, en minuscules. Le nom affiché est celui du commit le plus récent. Un co-auteur est crédité comme l'auteur, et une même adresse ne compte qu'une fois par commit. Ordre du générique : le plus de commits d'abord, puis par nom.
- **Agents.** Une liste d'adresses connues (`noreply@anthropic.com`, Codex, Cursor, aider, Jules, Devin…), les adresses no-reply GitHub de Copilot et des comptes `[bot]`, et les noms finissant par `[bot]`. Les adresses no-reply GitHub ordinaires (`123+alice@users.noreply.github.com`) restent humaines.
- **E-mails.** Ils servent de clé en base mais ne sortent jamais du module : ni dans l'API, ni dans le manifeste servi, ni dans les logs, ni vers DeepSeek. Les trailers (`Co-Authored-By`, `Signed-off-by`…) sont retirés des messages et les adresses restantes masquées avant l'envoi. Un nom vide, ou qui contient une adresse, est remplacé par « Anonyme ».
- **DeepSeek.** `POST https://api.deepseek.com/chat/completions` avec `DEEPSEEK_MODEL` (`deepseek-flash` par défaut), `response_format: { type: "json_object" }` et la réflexion désactivée (`thinking: { type: "disabled" }`), plus rapide et moins chère pour un titre de poste. Délai de 30 s, au plus 4 appels en parallèle, les 60 messages de commit les plus récents par intervenant. Le titre est borné à 80 caractères et la phrase à 240.
- **Cache** (`credit_titles`) par slop et intervenant, avec l'empreinte SHA-256 de ses SHA de commits. Seules les réussites sont mises en cache : un échec est retenté au déploiement suivant, même sans nouveau commit.
- **Repli.** En cas d'échec, l'intervenant garde son ancien titre s'il en avait un, sinon il reçoit « Contributeur·ice » avec une phrase vide. On s'écarte un peu du brief : perdre un titre déjà trouvé à cause d'une panne passagère serait pire que de garder l'ancien quelques heures.
- **Test réel.** `DEEPSEEK_API_KEY=… npx vitest run src/credits` lance aussi un appel à la vraie API, ignoré sans clé.

### Bot Discord (L5)

- **Adaptateur.** Toute la logique des commandes et des automatisations est dans `bot.ts`, qui ne parle à Discord qu'à travers l'interface `DiscordAdapter` (`adapter.ts`). `client.ts` l'implémente avec discord.js ; les tests utilisent un double en mémoire (`fake-discord.ts`) qui peut échouer sur commande.
- **Démarrage non bloquant.** `startDiscord` rend la main tout de suite : la connexion se fait en arrière-plan, et un token invalide ou un Discord injoignable ne fait que logguer une erreur. Les automatisations échouent alors proprement (logguées), le serveur HTTP continue.
- **Intents** (#27) : `Guilds`, `GuildMessages`, `MessageContent` (le seul privilégié, à activer dans le portail), `GuildMessageReactions` et `GuildMessagePolls`. Les commandes slash arrivent avec les rôles de l'auteur, sans `GuildMembers`. La liste et ses raisons sont dans `commands.ts` (`BOT_INTENT_REASONS`), affichées par `npm run discord:register`.
- **Permissions** (entier `2815127992749072`, détail et justification dans `commands.ts` et dans la sortie de `npm run discord:register`) : View Channels, Read Message History, Manage Channels, Manage Roles, Send Messages, Embed Links, Pin Messages, Send Polls, plus Send Messages in Threads, Create Public Threads et Create Private Threads. Ces trois dernières ne servent jamais à poster : Discord ne laisse un bot refuser une permission dans un salon que s'il la possède, et l'archivage les refuse à `@everyone`. Un test vérifie que l'entier, les noms des permissions et ceux des intents correspondent aux tableaux de `docs/SETUP.md`.
- **Rôle admin.** `/slop` est visible de tous, mais le bot vérifie `DISCORD_ADMIN_ROLE_ID` (même un administrateur du serveur doit avoir le rôle). Pour cacher la commande aux autres, on peut la restreindre dans Paramètres du serveur > Intégrations. `/leaderboard` est ouvert à tous et répond dans le salon ; les commandes admin et les erreurs répondent en privé (éphémère).
- **`/slop new`** crée le slop directement en `active` (il n'y a pas de commande pour publier un brouillon). Discord d'abord, base ensuite : si la création des salons échoue à mi-chemin, ceux déjà créés sont supprimés et rien n'est enregistré. Le titre est limité à 70 caractères (pour que « Slop of the week 2026-50 · titre » tienne dans les 100 d'un nom de catégorie), la prémisse à 1 500. Sans l'option `repo`, l'URL `https://github.com/Slop-Cafe/<slug>` est enregistrée sans vérification, et la réponse le signale. Une prémisse impossible à épingler n'empêche pas la création.
- **`/slop archive`** passe le slop en `archived`, puis refuse à `@everyone` d'écrire (messages, fils) dans la catégorie **et** dans chacun de ses salons : Discord ne propage pas les permissions d'une catégorie, c'est le client qui le fait quand on édite à la main. Le bot garde le droit de poster. La commande est idempotente : la relancer retente le verrouillage s'il avait échoué.
- **`/leaderboard slug [id]`** : sans `id`, le premier leaderboard du manifeste du build courant, tous builds confondus, 10 lignes. Autocomplétion des slugs et des identifiants de leaderboard.
- **Annonces.** Un build déployé est annoncé dans `last-build` (lien, hash court sur 7 caractères, notes). Les objectifs communautaires y sont postés aussi, à la création du slop (via `slop.created`) puis chaque jour à **17 h UTC** pour les slops actifs qui en déclarent. Heure fixe plutôt que « toutes les 24 h » : un redémarrage ne fait pas poster deux fois. Si le process est arrêté à cette heure-là, la journée est sautée.
- **Aucune mention.** Le bot ne notifie jamais personne (`allowedMentions` vide), même si un titre, un nom de joueur ou des notes de build contiennent `@everyone`.
- **Salons supprimés ou renommés à la main.** Les salons sont identifiés par leur id, donc un renommage ne change rien. Une suppression est repérée par l'événement `CHANNEL_DELETE` ou au premier envoi qui échoue : le bot loggue un avertissement et oublie le salon (ou l'id de catégorie). Il ne le recrée pas.

### Identité (L6)

- **Flux OAuth.** Code d'autorisation avec PKCE (S256), scope `identify` seul. `GET /auth/discord` range la connexion en cours (`state` aléatoire, vérificateur PKCE, `return_to`, `anon_id`) dans un cookie signé `slop_oauth`, limité à `/auth/discord` et valable 10 minutes, puis redirige vers Discord. Le callback le consomme (usage unique) et compare `state` en temps constant : sans ce cookie ou avec un `state` différent, c'est un 400, sans appel à Discord.
- **Session sans état.** Le cookie `slop_session` contient `<discord_user_id>:<expiration>`, signé HMAC-SHA256 avec `SESSION_SECRET` (cookies signés de Hono). Rien n'est stocké côté serveur : la déconnexion supprime le cookie, et changer `SESSION_SECRET` déconnecte tout le monde. Durée fixe de 30 jours, sans renouvellement glissant (pour ne jamais poser de cookie sur les fichiers de build, mis en cache comme immuables). `HttpOnly`, `SameSite=Lax`, `Secure` quand `NODE_ENV=production`.
- **Middleware d'identité.** Il ne lève jamais : cookie absent, falsifié ou expiré, membre inconnu, base en erreur, le visiteur est simplement anonyme. Il ne vérifie la signature et ne lit la base que si le cookie est présent.
- **Membre.** Nom affiché : le nom d'affichage Discord (`global_name`), sinon le nom d'utilisateur. Avatar : l'URL du CDN Discord, ou l'avatar par défaut si l'utilisateur n'en a pas. Mis à jour à chaque connexion. Le jeton d'accès Discord n'est utilisé qu'une fois pour lire l'utilisateur, il n'est jamais stocké.
- **Rattachement anonyme.** `anon_id` doit ressembler à un identifiant du SDK (`anon_` puis `[A-Za-z0-9_-]`, 64 caractères au plus), sinon il est ignoré. Un échec du rattachement est loggué mais n'empêche pas la connexion. Une connexion depuis la page d'accueil (sans `anon_id`) ne rattache rien : c'est `Slop.login()`, depuis un jeu, qui transmet l'identifiant anonyme.
- **`return_to`.** Seulement un chemin local (`/…`), de 1 024 caractères au plus. Une URL absolue, `//hôte`, `/\hôte` ou tout ce qui, une fois normalisé, sortirait du site, devient `/`.
- **Erreurs.** Connexion Discord non configurée : 503 sur `/auth/discord*` (`/api/me` répond toujours, anonyme). L'utilisateur refuse sur l'écran de Discord : retour à `return_to`, sans session. Discord refuse le code ou est injoignable : 502, rien n'est enregistré.
- **Déconnexion.** `POST /auth/logout` répond 204 ; avec `?return_to=`, il redirige (303) vers ce chemin, pour qu'un simple formulaire HTML suffise. Pas de vérification d'origine : déconnecter quelqu'un à distance est sans conséquence.
- **Développement.** L'URI de redirection est `${PUBLIC_URL}/auth/discord/callback` : ouvrez le site sur l'hôte de `PUBLIC_URL` (`localhost` et non `127.0.0.1`), sinon le cookie de connexion en cours n'est pas renvoyé au callback.

### Jeu de démo et test de bout en bout (L9)

- **Le jeu** vit dans [`examples/demo-clicker/`](examples/demo-clicker/README.md), autonome (son `package.json`, Vite + TypeScript sans framework, `base: './'`) pour servir de base au repo modèle `Slop-Cafe/slop-template`. Seul son dossier `e2e/` est propre à ce repo.
- **Déploiement** : `scripts/commits.mjs` (sans dépendance) produit `commits.json`, `scripts/deploy.sh` fait l'archive et l'appel `curl`. Le workflow d'exemple appelle le script ; le test e2e aussi, si bien que le chemin testé est celui de la CI des jeux. Un 409 (commit déjà déployé) n'est pas une erreur. Les commits de merge sont exclus du générique.
- **Le test e2e tourne dans un seul process vitest** : le vrai backend (`createServices` + `createApp`, bases dans un dossier temporaire, sans bot Discord ni `.env`) et Chromium piloté par la bibliothèque `playwright`. DeepSeek est doublé en remplaçant `fetch` pour `api.deepseek.com` avant la création de l'app : le vrai client DeepSeek (prompt, mode JSON, parsing) est exercé, sans réseau. Le slop et le membre sont créés par le `CommunityRepo`, comme le feraient `/slop new` et une connexion Discord ; la session est signée par le code du module auth.
- **CI** : un job `e2e` à côté de `check` (installation du jeu, ses tests unitaires, Chromium, puis `npm run test:e2e`). `npm run typecheck` vérifie aussi `examples/demo-clicker/e2e/`.

### Documentation et mise en ligne (L10)

- **Exemple de prémisse.** Les docs prennent « vider un trou noir à la petite cuillère » (`empty-a-black-hole`) plutôt que l'exemple du brief (`put-out-the-sun`), et mettent en avant des prémisses fun et des jeux qui peuvent continuer à vivre plutôt que l'autodérision (#24). BRIEF.md et les exemples du code (contrats, tests) gardent l'ancien exemple.
- **URL d'invitation écrite en clair dans SETUP.md**, avec l'entier de permissions de `commands.ts` (`2815127992749072` depuis #27). `npm run discord:register` l'affiche aussi, mais seulement après avoir enregistré les commandes, ce qui suppose le bot déjà présent sur le serveur.
- **Un token de bot, un process.** SETUP.md fait tester l'instance en local avant la mise en ligne, puis recommande une seconde application Discord et un serveur de test pour développer : deux process connectés avec le même token recevraient tous les deux les commandes, chacun avec sa propre base.
- **Démo en ligne.** Le jeu de démo est mis en ligne sous le slug `demo-clicker` (fixé dans son `slop.json`), créé par `/slop new` avec ce repo comme `repo`, et déployé à la main avec `scripts/deploy.sh` et le `DEPLOY_TOKEN` de production. Son générique reste vide tant qu'aucun commit n'est postérieur à la création du slop. On peut l'archiver une fois la chaîne vérifiée.
- **`.env.example`** liste exactement les variables lues par `src/config.ts`, ni plus ni moins. Ses commentaires sont en anglais, comme le code ; les docs sont en français.

### Lecture des salons, sondages et API de l'agent (#27)

- **Salons** (remplacés depuis par les trois salons de #30, voir plus bas). `/slop new` crée `gameplay` (prémisse épinglée), `lore`, `progression`, `last-build` (builds et objectifs), `feedback` et `votes` (sondages). Changement de contrat (`ChannelKind`) hors du gel de L0, fait dans un commit dédié. La migration `community/002_channel_kinds` reconstruit `slop_channels` (SQLite ne modifie pas une contrainte `CHECK`) avec une correspondance simple, puisque rien n'est en production : `game-design` → `gameplay`, `scenario` → `lore`, `playable-build` → `last-build`, `progression` et `feedback` inchangés, `mechanics` oublié (le salon Discord reste, il n'est plus suivi). Un slop créé avant n'a pas de `votes` : les sondages y sont refusés (409).
- **L'agent passe par l'API**, avec son propre jeton `AGENT_TOKEN` (il peut écrire, contrairement à `API_READ_TOKEN`). Le bot reste la seule identité Discord. « Uniquement des sondages » est garanti par l'API : aucune route ne fait poster autre chose. Détail des routes : [docs/AGENT_API.md](docs/AGENT_API.md).
- **Stockage** (module `discussions`, tables dans `community.db`, sans clé étrangère vers `slops`, comme les crédits) : `discussion_messages` (id Discord, slop, salon, fil, auteur avec son nom affiché et un drapeau bot, contenu, dates de création, d'édition et de suppression, réponse, pièces jointes en JSON), `discussion_reactions` (une ligne par message, émoji et membre), `polls`, `poll_votes` (votes en direct, remplacés par les votants définitifs à la clôture) et `decisions`. Les messages du bot (prémisse, annonces, sondages) sont stockés aussi : ils font partie du fil. Un sondage apparaît avec `📊 question` comme texte.
- **Suppression.** Le message reste en base comme trace (`deleted_at`), mais son contenu et ses pièces jointes sont effacés : son auteur ne voulait plus qu'on le lise. Une édition qui arrive après est ignorée.
- **Ingestion.** `client.ts` traduit les événements de discord.js (avec les partials `Message`, `Channel`, `Reaction`, `User`, `Poll`, `PollAnswer`, pour les messages hors cache) en objets simples, passés au `SlopTracker` (`tracker.ts`), testé avec le double `fake-discord.ts` comme le reste du bot. Le salon d'un message est celui de son fil parent, s'il est dans un fil. Tout ce qui n'est pas dans un salon d'un slop est ignoré ; un slop archivé n'est plus suivi (ni nouveaux messages, ni rattrapage), mais son historique reste lisible. Les réactions et suppressions s'appliquent à tout message déjà connu.
- **Rattrapage au démarrage** (`ClientReady`) : pour chaque slop actif ou brouillon, chaque salon et ses fils (actifs, et les 100 fils publics archivés les plus récents), le bot lit l'historique après le dernier message connu, par pages de 100, 5 000 messages au plus par salon, réactions comprises. Puis il relit les votes des sondages ouverts et clôt ceux qui sont finalisés. Limite : une édition, une suppression ou une réaction faite pendant l'arrêt sur un message déjà connu n'est pas rattrapée (il faudrait relire tout l'historique).
- **Pagination de `/discussions`** : ordre chronologique `(created_at, id)`, curseur opaque (position du dernier message de la page, en base64url) plutôt qu'un id de message : il reste valable si ce message est supprimé, et départage les messages de la même milliseconde. `limit` de 1 à 200, 50 par défaut ; `since` en ISO 8601.
- **Sondages.** Sondage Discord natif dans `votes`, `duration_hours` de 1 à 768 (24 par défaut), 2 à 10 réponses distinctes de 55 caractères au plus, question de 300 au plus. L'id du sondage est celui de son message Discord. Les votes sont suivis en direct (`messagePollVoteAdd`/`Remove`). Seuls les sondages lancés par l'API sont suivis ; un sondage posté à la main reste un message.
- **Clôture.** Un sondage n'est clos qu'une fois le décompte **finalisé** par Discord (`resultsFinalized`), ce qui arrive un peu après l'expiration ou la fin anticipée. Trois déclencheurs, idempotents : le message de résultat que Discord poste dans le salon, l'édition du message du sondage, et un balayage toutes les 5 minutes (et au démarrage) des sondages échus ou dont la fin a été demandée. Les chiffres définitifs sont ceux de Discord ; les votants sont relus à ce moment. Le bot poste alors le résultat dans `votes`. Un sondage dont le message a été supprimé reste ouvert, sans décision (avertissement une fois).
- **Décision.** La ou les réponses en tête gagnent. Une seule : `adopted`. Plusieurs à égalité, ou aucun vote : `no_majority`, que l'agent ne doit pas trancher seul. Pour un sondage à choix multiples, on compare les voix par réponse, comme Discord.
- **Bot absent.** Le routeur de l'API est monté avec le reste ; `index.ts` lui branche le bot une fois démarré (`DiscussionsModule.setPollPublisher`). Sans bot (non configuré ou injoignable), lancer ou clore un sondage répond 503, la lecture fonctionne.

### Trois salons et catégorie modèle (#30)

- **Trois salons au lieu de six**, pour que la discussion ne s'éparpille pas : `game-design` (toute la discussion du jeu, prémisse épinglée), `last-build` (annonces de builds et objectifs, et retours de partie des joueurs), `votes` (sondages). La migration `community/003_three_channels` recrée `slop_channels` avec le nouveau `CHECK`, vide : les salons et messages des slops d'avant ne sont pas repris, on repart de zéro (serveur Discord neuf, base de prod vidée de ses slops avant le déploiement). `/discussions?channel=` n'accepte plus que les trois noms (`400` sinon).
- **Catégorie modèle** (`DISCORD_TEMPLATE_CATEGORY_ID`, facultative). `DiscordAdapter.createCategory(name, { templateId })` recopie les remplacements de permissions (rôles et membres) du modèle, plus un remplacement membre pour le bot (`BOT_CHANNEL_ACCESS` : voir, écrire, lire l'historique, embeds, épingler, sondages), qui l'emporte même si le modèle ferme tout à `@everyone`. Le modèle est lu au moment de chaque `/slop new` : le modifier ne touche que les slops suivants.
- **Synchronisation des salons.** La doc de l'API Discord ne dit pas ce que reçoit un salon créé sous une catégorie sans `permission_overwrites` : `createTextChannel` lui passe donc explicitement ceux de sa catégorie. Des remplacements identiques, c'est ce que Discord appelle « synchronisé ».
- **Modèle introuvable** (supprimé, mauvais id, pas une catégorie) : l'adaptateur rejette avec `MissingChannelError` avant de rien créer, le bot logue un avertissement et recrée la catégorie sans modèle. Toute autre erreur (par exemple un modèle qui accorde une permission que le bot n'a pas, ce que Discord refuse) suit le chemin habituel : rollback et réponse « permissions du bot ? ».
- **Archivage par-dessus le modèle.** `lockCategory` refuse d'écrire à `@everyone` **et** à chaque rôle ou membre qui a un remplacement sur la catégorie et ses salons (sinon un rôle autorisé par le modèle continuerait d'écrire), puis redonne au bot son accès. Le type du remplacement est passé à discord.js, qui ne connaît pas les membres hors cache (pas d'intent `GuildMembers`).
