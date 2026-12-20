# Mise en place de slop-cafe

Ce guide part de zéro : pas de serveur Discord, pas de bot, pas de clé. Il mène jusqu'à une instance qui tourne en local, puis renvoie vers [DEPLOY.md](DEPLOY.md) pour la mise en ligne sur `https://slop-cafe.lazone.at`. Une checklist de mise en ligne termine le document.

Comptez une heure la première fois. Gardez un fichier texte ouvert (hors du repo) pour noter les identifiants au fur et à mesure : ils finissent tous dans le `.env` (étape 6).

**Ce qu'il faut avant de commencer :**

- un compte Discord ;
- Node 24 et git sur votre machine (`nvm use` lit `.nvmrc`), et un clone de ce repo ;
- un compte DeepSeek, avec un peu de crédit (facultatif : sans clé, tout le monde est « Contributeur·ice » au générique) ;
- les droits de propriétaire sur l'organisation GitHub [Slop-Cafe](https://github.com/Slop-Cafe) ;
- pour la mise en ligne : un accès à `poweredge` (voir [DEPLOY.md](DEPLOY.md)).

## 1. Le serveur Discord et le rôle admin

### Créer le serveur

1. Dans Discord, le **+** en bas de la liste des serveurs, puis **Créer le mien** > **Pour moi et mes amis**, et donnez-lui un nom (`slop-cafe`).
2. Pas besoin de préparer de salons pour les slops : le bot crée une catégorie et ses salons à chaque `/slop new`. Gardez les salons généraux que vous voulez (accueil, règles, discussion libre).

### Activer le mode développeur

Il permet de copier l'identifiant (ID) de n'importe quel serveur, rôle ou salon, ce dont on a besoin plus bas.

**Paramètres utilisateur** (la roue dentée en bas à gauche) > **Avancés** > **Mode développeur** : activé.

### Créer le rôle admin

Seuls les membres qui ont ce rôle peuvent lancer `/slop new` et `/slop archive`. Le bot vérifie le rôle lui-même : **même le propriétaire du serveur ou un administrateur doit l'avoir**.

1. **Paramètres du serveur** > **Rôles** > **Créer un rôle**. Nommez-le (`slop-admin`). Il n'a besoin d'aucune permission Discord particulière : c'est une simple étiquette que le bot lit.
2. Onglet **Gérer les membres** du rôle > **Ajouter des membres** : ajoutez-vous, et les autres personnes qui lanceront les slops.
3. Dans la liste des rôles, **…** à droite du rôle (ou clic droit) > **Copier l'identifiant du rôle**. Notez-le : c'est `DISCORD_ADMIN_ROLE_ID`.

### Facultatif : la catégorie modèle

Par défaut, la catégorie d'un slop et ses salons prennent les permissions par défaut du serveur : tout le monde les voit et y écrit. Pour décider une fois pour toutes qui voit et qui écrit (par exemple, réserver les slops à un rôle `joueurs`), préparez une catégorie modèle : chaque `/slop new` recopie ses permissions sur la nouvelle catégorie, et ses salons sont synchronisés avec elle, sauf `logbook` (voir plus bas).

1. Clic droit dans la liste des salons > **Créer une catégorie**. Nommez-la (`modèle-slop`) et rendez-la **privée** si personne n'a besoin de la voir : elle ne sert qu'à porter des permissions, aucun salon dedans.
2. Clic droit sur la catégorie > **Modifier la catégorie** > **Permissions** : réglez `@everyone`, les rôles et les membres comme vous voulez que soit chaque slop. Seuls les remplacements (rôles et membres) sont recopiés.
3. Toujours dans **Permissions**, ajoutez le **rôle du bot** (celui qui porte son nom) et cochez **Voir les salons**. Le bot lit le modèle à chaque `/slop new` : s'il ne le voit pas, Discord lui en refuse l'accès. Cette autorisation est recopiée sur les catégories des slops comme les autres, sans conséquence : le bot y a déjà son propre accès.
4. Clic droit sur la catégorie > **Copier l'identifiant du salon** : c'est `DISCORD_TEMPLATE_CATEGORY_ID`.

Ce qu'il faut savoir :

- **Le bot garde toujours la main.** Même si le modèle refuse tout à `@everyone`, le bot ajoute sur la catégorie d'un slop un remplacement à son nom (voir les salons, écrire, lire l'historique, intégrer des liens, épingler, publier des sondages). Sur le modèle lui-même, il ne lui faut que **Voir les salons** (étape 3).
- **Le modèle ne peut accorder ou refuser que des permissions que le bot a lui-même** (celles de l'étape 4) : c'est une règle de Discord pour tout bot qui pose des permissions. Si le modèle touche à une permission que le bot n'a pas (Gérer les messages, Mentionner @everyone, Gérer les permissions…), Discord refuse la création et `/slop new` répond « permissions du bot ? » sans rien laisser derrière lui. Retirez-la du modèle.
- **Modèle introuvable** (supprimé, mauvais identifiant, ou un salon au lieu d'une catégorie) : le slop est créé quand même, avec les permissions par défaut, et les logs portent l'avertissement `Template category not found (DISCORD_TEMPLATE_CATEGORY_ID)`.
- **Modèle invisible pour le bot** (son rôle n'a pas **Voir les salons** sur le modèle) : même chose, slop créé avec les permissions par défaut, et l'avertissement `The bot cannot see the template category <id>` dit quoi corriger.
- **Modifier le modèle ne change que les slops suivants**, dès le prochain `/slop new`, sans redémarrer le bot. Les slops existants gardent leurs permissions, à régler à la main si besoin.
- **`logbook` est en lecture seule.** C'est le journal de bord du slop, tenu par le bot. Il part des permissions de la catégorie, puis le droit d'écrire (et d'ouvrir des fils) y est retiré à `@everyone` et à chaque rôle ou membre qui a un remplacement, donc aussi aux rôles autorisés à écrire par le modèle. Le droit de voir ne change pas : qui voit la catégorie lit le journal.
- **L'archivage passe par-dessus.** `/slop archive` retire le droit d'écrire à `@everyone` et à chaque rôle ou membre qui a un remplacement sur la catégorie, donc aussi aux rôles autorisés par le modèle (les administrateurs du serveur écrivent partout, c'est Discord).

### Noter l'ID du serveur et un lien d'invitation

- Clic droit sur l'icône du serveur > **Copier l'identifiant du serveur** : c'est `DISCORD_GUILD_ID`.
- Clic droit sur l'icône du serveur > **Inviter des gens** > **Modifier le lien d'invitation** : **Expire après : Jamais**, puis copiez le lien (`https://discord.gg/…`). C'est `DISCORD_INVITE_URL`, le bouton « Rejoindre le Discord » de la page d'accueil. Les invitations existantes se retrouvent dans **Paramètres du serveur** > **Invitations**.

## 2. L'application et le bot sur le portail développeur

Une « application » Discord porte à la fois le bot (qui crée les salons et poste les annonces) et la connexion « Se connecter avec Discord » du site (OAuth2). Une seule application suffit pour les deux.

Ouvrez https://discord.com/developers/applications, connectez-vous avec votre compte Discord, puis **New Application**. Nom : `slop-cafe` (c'est le nom affiché sur l'écran de connexion du site). Acceptez les conditions, **Create**.

### General Information

- **Application ID** : copiez-le. C'est `DISCORD_APP_ID`, qui sert aussi d'identifiant client OAuth2.
- Vous pouvez y mettre une icône et une description : elles s'affichent sur l'écran de connexion et sur le profil du bot.

### Installation

- **Installation Contexts** : cochez **Guild Install** seulement (décochez **User Install**). Le bot ne s'installe que sur un serveur.
- **Install Link** : **None**. On utilise notre propre URL d'invitation, qui porte les permissions exactes (étape 4). Ce réglage est aussi nécessaire pour rendre le bot privé juste après : Discord refuse un bot privé qui a un lien d'installation fourni par Discord.
- **Save Changes**.

### Bot

1. **Reset Token**, confirmez, puis **Copy**. C'est `DISCORD_TOKEN`. Discord ne le montre qu'une fois : si vous le perdez, refaites **Reset Token** (l'ancien cesse de marcher). C'est le mot de passe du bot : il ne va que dans `.env`, jamais dans un commit, un message ou une capture d'écran.
2. **Public Bot** : désactivé. Seul le propriétaire de l'application peut alors inviter le bot : personne ne peut l'ajouter à un autre serveur.
3. **Requires OAuth2 Code Grant** : désactivé.
4. **Privileged Gateway Intents** : activez **Message Content Intent**, laissez **Presence Intent** et **Server Members Intent** désactivés. Voir ci-dessous.
5. **Save Changes**.

### Intents : pourquoi un seul intent privilégié

Les intents sont les flux d'événements que le bot reçoit de Discord. Le bot demande le strict minimum, déclaré dans le code (`BOT_INTENTS`, [`src/discord/commands.ts`](../src/discord/commands.ts)) :

| Intent | Privilégié | Pourquoi |
|---|---|---|
| `Guilds` | non | remplit le cache du serveur et de ses salons (où le bot crée la catégorie d'un slop), et livre la suppression d'un salon, pour que le bot oublie un salon supprimé à la main au lieu de planter. |
| `GuildMessages` | non | reçoit la création, l'édition et la suppression des messages, pour suivre les discussions des salons d'un slop. |
| `MessageContent` | **oui** | lit le texte de ces messages. Sans lui, Discord livre des messages vides. C'est la matière première de l'agent du slop, qui en tire les specs. |
| `GuildMessageReactions` | non | suit les réactions aux messages, que l'agent lit avec les commentaires. |
| `GuildMessagePolls` | non | suit les votes des sondages lancés dans `votes`, dont les résultats sont contraignants pour les specs. |

Pas besoin de `GuildMembers` (Server Members) : les commandes slash arrivent avec les rôles de la personne qui les lance, et les messages avec le nom de leur auteur.

`MessageContent` est le seul intent à activer dans le portail. Il n'exige aucune vérification de Discord tant que le bot est sur moins de 100 serveurs, ce qui est le cas d'un bot privé.

**Ce que le bot garde.** Le bot enregistre en base les messages et les réactions des salons des slops, et seulement ceux-là : contenu, auteur, dates. Un message supprimé dans Discord perd son contenu en base, seule sa trace reste. Ces données servent à l'agent du slop, qui les lit par l'API du backend ([AGENT_API.md](AGENT_API.md)). Il ne lit ni les salons généraux du serveur ni les messages privés. Dites-le aux membres, par exemple dans le salon des règles.

## 3. La connexion OAuth2 du site

Le site propose « Se connecter avec Discord » : un joueur connecté apparaît dans les leaderboards sous son nom Discord. Le site ne demande que le scope `identify` (identifiant, nom, avatar), jamais l'e-mail ni la liste des serveurs.

Onglet **OAuth2** de l'application :

1. **Client ID** : c'est le même que l'Application ID, rien à noter de plus.
2. **Client Secret** > **Reset Secret**, confirmez, copiez. C'est `DISCORD_CLIENT_SECRET`. Même régime que le token : montré une fois, secret.
3. **Redirects** > **Add Redirect**, et ajoutez ces deux adresses, exactement (sans barre finale) :

   ```
   https://slop-cafe.lazone.at/auth/discord/callback
   http://localhost:3000/auth/discord/callback
   ```

   La première sert en production, la seconde en local. Le site envoie à Discord `${PUBLIC_URL}/auth/discord/callback` : Discord refuse la connexion (« Invalid OAuth2 redirect_uri ») si cette adresse n'est pas dans la liste au caractère près. Si vous changez `PORT` ou `PUBLIC_URL`, ajoutez l'adresse correspondante.

4. **Save Changes**.

N'utilisez pas l'**OAuth2 URL Generator** de cette page : l'URL d'invitation du bot est donnée à l'étape suivante.

En local, ouvrez le site sur `http://localhost:3000` et non sur `http://127.0.0.1:3000` : le cookie de la connexion en cours est lié à l'hôte de `PUBLIC_URL`, et il ne serait pas renvoyé au retour de Discord.

## 4. Inviter le bot sur le serveur

### L'URL d'invitation

Remplacez `<APP_ID>` par l'Application ID et ouvrez cette adresse dans le navigateur où vous êtes connecté à Discord :

```
https://discord.com/oauth2/authorize?client_id=<APP_ID>&scope=bot+applications.commands&permissions=2815127992749072
```

Choisissez le serveur slop-cafe, vérifiez les permissions listées, **Autoriser**. Le bot apparaît dans la liste des membres, hors ligne tant que le backend ne tourne pas. Discord lui crée un rôle à son nom, qui porte ces permissions : ne les retirez pas.

`npm run discord:register` (étape 7) affiche la même URL, calculée depuis le code ([`inviteUrl` dans `src/discord/commands.ts`](../src/discord/commands.ts)). Si les permissions changent un jour, reprenez l'URL qu'il affiche et réinvitez le bot : Discord met à jour son rôle.

Les deux scopes :

- `bot` : ajoute l'utilisateur bot au serveur, avec les permissions ci-dessous ;
- `applications.commands` : autorise l'application à déclarer ses commandes slash sur le serveur.

### Les permissions, et pourquoi chacune

Le strict minimum, avec la raison de chacune (la même liste que celle affichée par `npm run discord:register`) :

| Permission | Pourquoi |
|---|---|
| View Channels | voir les salons d'un slop, pour y poster et en lire les messages. |
| Read Message History | relire les messages postés pendant que le backend était arrêté, pour que l'agent n'en rate aucun. |
| Manage Channels | créer la catégorie et les quatre salons d'un slop (`game-design`, `last-build`, `votes`, `logbook`), et les supprimer si la création échoue à mi-chemin ; créer `logbook` dans la catégorie d'un slop qui n'en a pas, au démarrage. |
| Manage Roles | poser les permissions de la catégorie et de ses salons : celles de la catégorie modèle à la création, la lecture seule de `logbook`, la lecture seule à l'archivage (« Gérer les permissions » au niveau d'un salon). Le bot ne crée et ne modifie aucun rôle. |
| Send Messages | poster la prémisse, les annonces de builds et l'état des objectifs communautaires. |
| Embed Links | afficher leaderboards, builds et objectifs en encadrés (embeds). |
| Pin Messages | épingler la prémisse dans `game-design`. |
| Send Polls | publier dans `votes` les sondages lancés par l'agent du slop. C'est la seule chose que l'agent peut faire poster au bot. |
| Send Messages in Threads | jamais utilisée pour poster. Discord ne laisse un bot refuser une permission dans un salon que s'il l'a lui-même, et l'archivage la refuse à `@everyone`. |
| Create Public Threads | idem : refusée à `@everyone` à l'archivage. |
| Create Private Threads | idem. |

Ce que le bot n'a pas, volontairement : Administrator, Manage Server, Manage Messages, Mention Everyone. Il lit les salons des slops, mais n'y modifie ni ne supprime aucun message. Il ne mentionne jamais personne, même si un titre ou des notes de build contiennent `@everyone`.

### Facultatif : cacher `/slop` aux non-admins

`/slop` est visible de tous les membres, mais refusée à ceux qui n'ont pas le rôle admin (réponse privée). Pour la cacher aussi : **Paramètres du serveur** > **Intégrations** > le bot > **/slop** > retirez `@everyone` et ajoutez le rôle admin. `/leaderboard` reste ouverte à tous.

## 5. La clé DeepSeek

DeepSeek invente le titre de poste de chaque intervenant au générique (« Ingénieur·e en physique des petites cuillères »). C'est facultatif : sans clé, ou si DeepSeek est injoignable, chacun reçoit « Contributeur·ice », et les déploiements ne sont jamais bloqués.

1. Créez un compte sur https://platform.deepseek.com.
2. **Top up** : l'API est prépayée et refuse les appels sans solde. Quelques dollars suffisent largement : un appel par intervenant et par slop, seulement quand il a de nouveaux commits.
3. **API keys** > **Create new API key**, nommez-la `slop-cafe`, copiez-la. C'est `DEEPSEEK_API_KEY`. Elle n'est montrée qu'une fois.
4. `DEEPSEEK_MODEL` : laissez la valeur par défaut, `deepseek-flash`, sauf si la liste des modèles de la doc DeepSeek a changé.

Pour vérifier la clé : `DEEPSEEK_API_KEY=… npx vitest run src/credits` lance, en plus des tests, un vrai appel à l'API.

## 6. Le fichier `.env`

```sh
cp .env.example .env
chmod 600 .env
```

`.env` est gitignoré et lu au démarrage (`npm run dev`, `npm start`, `npm run discord:register`) depuis le dossier courant. Toutes les variables lues par le backend sont dans [`.env.example`](../.env.example) et dans [`src/config.ts`](../src/config.ts), qui les valide : au démarrage, une erreur liste tous les problèmes d'un coup.

En développement, tout est facultatif : les secrets prennent des valeurs de dev, et le bot, la connexion Discord et DeepSeek se désactivent avec un avertissement s'il leur manque une variable. En production (`NODE_ENV=production`), l'application refuse de démarrer sans `PUBLIC_URL`, les quatre secrets et les cinq variables Discord.

### Variable par variable

**Exécution.** Sur lazone, `docker-compose.yml` fixe ces quatre-là (`production`, `3000`, `https://slop-cafe.lazone.at`, `/app/data`) : inutile de les mettre dans le `.env` du serveur.

| Variable | Valeur | Où la trouver |
|---|---|---|
| `NODE_ENV` | `development` en local | `development`, `production` ou `test`. |
| `PORT` | `3000` | port HTTP. Si vous le changez, changez aussi `PUBLIC_URL` et la redirection OAuth2. |
| `PUBLIC_URL` | `http://localhost:3000` en local | l'adresse publique du site, sans barre finale. Elle sert aux liens (annonces Discord) et à l'URI de redirection OAuth2. Obligatoire en production. |
| `DATA_DIR` | `./data` | dossier des bases SQLite et des builds des jeux. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` ou `error`. |

**Secrets.** Aucun service ne les donne : générez-les, chacun différent.

| Variable | Commande | Rôle |
|---|---|---|
| `SESSION_SECRET` | `openssl rand -hex 32` | signe les cookies de session. 32 caractères au moins en production. Le changer déconnecte tout le monde. |
| `DEPLOY_TOKEN` | `openssl rand -hex 24` | jeton que la CI des jeux envoie pour déployer un build. 16 caractères au moins. **La même valeur** va dans le secret d'organisation GitHub (étape 8). |
| `API_READ_TOKEN` | `openssl rand -hex 24` | jeton de lecture brute des événements (`GET /api/events`), pour les agents d'analyse. 16 caractères au moins. |
| `AGENT_TOKEN` | `openssl rand -hex 24` | jeton de l'API de l'agent du slop ([AGENT_API.md](AGENT_API.md)) : lecture des discussions, sondages, décisions. Distinct d'`API_READ_TOKEN`, puisqu'il permet de faire publier des sondages au bot. 16 caractères au moins. |

Un jeton de production n'a rien à faire sur une machine de développement : générez des valeurs différentes pour le `.env` local et pour celui de `poweredge`, sauf si vous voulez déployer un jeu à la main depuis votre machine vers la production (il faut alors le `DEPLOY_TOKEN` de production, voir la checklist).

**Discord.** Le bot a besoin des quatre premières, la connexion du site de `DISCORD_APP_ID` et `DISCORD_CLIENT_SECRET`.

| Variable | Où la trouver |
|---|---|
| `DISCORD_TOKEN` | portail développeur > l'application > **Bot** > **Reset Token** (étape 2). |
| `DISCORD_APP_ID` | portail développeur > **General Information** > **Application ID** (étape 2). |
| `DISCORD_GUILD_ID` | clic droit sur l'icône du serveur > **Copier l'identifiant du serveur** (étape 1, mode développeur). |
| `DISCORD_ADMIN_ROLE_ID` | **Paramètres du serveur** > **Rôles** > **…** > **Copier l'identifiant du rôle** (étape 1). |
| `DISCORD_CLIENT_SECRET` | portail développeur > **OAuth2** > **Client Secret** > **Reset Secret** (étape 3). |
| `DISCORD_INVITE_URL` | le lien `https://discord.gg/…` sans expiration (étape 1). Facultatif : sans lui, la page d'accueil n'a pas de bouton « Rejoindre le Discord ». |
| `DISCORD_TEMPLATE_CATEGORY_ID` | clic droit sur la catégorie modèle > **Copier l'identifiant du salon**. Ses permissions sont recopiées sur la catégorie de chaque nouveau slop. Facultatif : sans elle, les permissions par défaut du serveur s'appliquent. |

**DeepSeek.**

| Variable | Où la trouver |
|---|---|
| `DEEPSEEK_API_KEY` | platform.deepseek.com > **API keys** (étape 5). Facultatif. |
| `DEEPSEEK_MODEL` | `deepseek-flash` par défaut. |

**GitHub.**

| Variable | Où la trouver |
|---|---|
| `GITHUB_TOKEN` | jeton d'accès personnel à droits limités sur l'organisation (Administration et Contents en lecture et écriture). Facultatif : sans lui, `/slop new` ne crée pas le repo du jeu. |
| `GITHUB_ORG` | `Slop-Cafe` par défaut. |
| `GITHUB_TEMPLATE_REPO` | `slop-template` par défaut. |
| `GITHUB_WEBHOOK_SECRET` | `openssl rand -hex 32`, la même valeur dans le webhook de l'organisation (étape 8). Facultatif : sans lui, `POST /api/github/webhook` répond 503 et les issues et PR n'arrivent pas dans `logbook`. |

### Un seul bot à la fois

Deux process qui se connectent avec le même `DISCORD_TOKEN` reçoivent tous les deux les commandes, et chacun a sa propre base : un `/slop new` lancé pendant que le bot local et celui de production tournent serait traité deux fois, ou enregistré dans la mauvaise base. Donc :

- pour la mise en place, testez en local (étape 7), puis arrêtez le backend local avant de déployer ;
- pour développer ensuite sans toucher au vrai serveur, créez une seconde application (`slop-cafe-dev`) et un serveur Discord de test en suivant les mêmes étapes, et mettez leurs valeurs dans votre `.env` local. La redirection `http://localhost:3000/auth/discord/callback` va alors sur cette application de dev.

## 7. Enregistrer les commandes slash et tester en local

```sh
npm install
npm run discord:register
```

Le script déclare `/slop` et `/leaderboard` sur le serveur `DISCORD_GUILD_ID` (commandes de serveur, disponibles tout de suite), puis affiche l'URL d'invitation, la liste des permissions et celle des intents. À relancer après chaque changement de [`src/discord/commands.ts`](../src/discord/commands.ts) ; le relancer sans changement ne fait rien de mal.

Les commandes sont attachées au serveur, pas au process : les enregistrer depuis votre machine vaut pour la production. Sur `poweredge`, l'équivalent est `docker compose exec slop-cafe node dist/discord/register.js` ([DEPLOY.md](DEPLOY.md), étape 6).

| Erreur | Cause |
|---|---|
| `Discord bot not configured: set DISCORD_TOKEN, …` | une des quatre variables du bot manque dans `.env`, ou vous n'êtes pas à la racine du repo. |
| `401: Unauthorized` | `DISCORD_TOKEN` faux ou régénéré depuis. |
| `Missing Access` (code 50001) | le bot n'est pas sur le serveur `DISCORD_GUILD_ID` (étape 4), ou l'ID n'est pas celui du serveur. |

Puis lancez le backend :

```sh
npm run dev
```

Vérifiez :

1. Les logs affichent `Discord bot connected as slop-cafe#…`, et aucune erreur `The bot is not a member of DISCORD_GUILD_ID`. Le bot passe en ligne dans Discord.
2. `curl localhost:3000/health` renvoie `"integrations":{"discord_bot":true,"discord_oauth":true,"deepseek":true}` (`deepseek` à `false` si vous n'avez pas de clé).
3. http://localhost:3000 affiche la page d'accueil avec le bouton « Rejoindre le Discord » ; « Se connecter avec Discord » ramène sur le site, connecté.
4. Dans Discord, `/slop new slug:test-setup title:Test premise:Vérifier que tout marche`, avec le rôle admin : une catégorie « Slop of the week … · Test » apparaît avec quatre salons (`game-design`, `last-build`, `votes`, `logbook`), la prémisse est épinglée dans `game-design` et `logbook` s'ouvre sur sa première ligne, en lecture seule (un membre sans rôle admin ne peut pas y écrire). Avec `DISCORD_TEMPLATE_CATEGORY_ID`, la catégorie et ses salons ont les permissions du modèle (onglet **Permissions** de la catégorie, et « Synchronisé avec la catégorie » sur chaque salon). Sans le rôle, la commande est refusée.
5. `/slop archive slug:test-setup` : la catégorie passe en lecture seule pour `@everyone` (et pour les rôles autorisés par le modèle).

Ce slop de test n'existe que dans votre base locale (`./data`) : supprimez sa catégorie et ses salons à la main dans Discord (le bot le tolère), puis arrêtez `npm run dev` avant de passer à la suite.

## 8. L'organisation GitHub Slop-Cafe

Chaque slop a son repo public `Slop-Cafe/<slug>`, créé depuis le modèle [`Slop-Cafe/slop-template`](https://github.com/Slop-Cafe/slop-template) (voir [GAMES.md](GAMES.md)). Sa CI déploie sur ce backend sans aucune configuration par repo, grâce à deux réglages faits **une seule fois** au niveau de l'organisation.

Les repos des jeux sont **publics** : sur le plan GitHub Free, les secrets et variables d'organisation ne sont pas accessibles aux repos privés.

### Le secret `DEPLOY_TOKEN`

**Settings** de l'organisation > **Secrets and variables** > **Actions** > onglet **Secrets** > **New organization secret** :

- **Name** : `DEPLOY_TOKEN` ;
- **Value** : la valeur exacte de `DEPLOY_TOKEN` dans le `.env` de **production** (celui de `poweredge`) ;
- **Repository access** : l'option qui couvre tous les repos publics de l'organisation (sur le plan Free, les repos privés n'y ont de toute façon pas accès). Évitez « Selected repositories », qu'il faudrait compléter à chaque slop.

### La variable `SLOP_CAFE_URL`

Même page, onglet **Variables** > **New organization variable** :

- **Name** : `SLOP_CAFE_URL` ;
- **Value** : `https://slop-cafe.lazone.at` (sans barre finale) ;
- **Repository access** : comme le secret.

### Avec la CLI `gh`

Équivalent, si vous êtes propriétaire de l'organisation (`gh auth refresh -s admin:org` au besoin) :

```sh
gh secret set DEPLOY_TOKEN --org Slop-Cafe --visibility all          # demande la valeur, sans la laisser dans l'historique
gh variable set SLOP_CAFE_URL --org Slop-Cafe --visibility all --body https://slop-cafe.lazone.at
gh secret list --org Slop-Cafe && gh variable list --org Slop-Cafe
```

### Les Actions

**Settings** de l'organisation > **Actions** > **General** : les Actions doivent être autorisées, au moins celles créées par GitHub (le workflow des jeux n'utilise que `actions/checkout` et `actions/setup-node`).

Si vous changez un jour `DEPLOY_TOKEN` sur `poweredge`, mettez à jour le secret d'organisation en même temps, sinon tous les déploiements de jeux répondent 401.

### Le jeton GitHub (`GITHUB_TOKEN`)

Avec ce jeton, `/slop new` crée lui-même `Slop-Cafe/<slug>` depuis le modèle, en public, et y écrit le slug dans `public/slop.json` : ce commit déclenche le premier déploiement. Sans lui, tout le reste marche, mais le repo se crée à la main (checklist de [GAMES.md](GAMES.md#checklist--nouveau-slop-)).

C'est un jeton d'accès personnel **fine-grained**, limité à l'organisation et à deux permissions. Il agit en votre nom : les repos et le commit du manifeste apparaissent comme créés par votre compte.

**1. Autoriser les jetons fine-grained sur l'organisation.** **Settings** de l'organisation > **Personal access tokens** > **Settings** :

- onglet **Fine-grained tokens** : cochez **Allow access via fine-grained personal access tokens** ;
- si vous gardez **Require administrator approval**, le jeton restera « en attente » après sa création : approuvez-le dans **Personal access tokens** > **Pending requests** (c'est vous l'administrateur, ça prend dix secondes).

**2. Créer le jeton.** Avatar en haut à droite > **Settings** > **Developer settings** > **Personal access tokens** > **Fine-grained tokens** > **Generate new token** :

- **Token name** : `slop-cafe-backend` ;
- **Resource owner** : `Slop-Cafe` (pas votre compte personnel : sinon le jeton ne voit pas l'organisation) ;
- **Expiration** : 90 jours, par exemple. Évitez « No expiration » : un jeton qui fuit doit mourir de lui-même ;
- **Repository access** : **All repositories**. Les repos des slops n'existent pas encore au moment de créer le jeton, « Only select repositories » ne les couvrirait pas ;
- **Permissions** > **Repository permissions** :
  - **Administration** : **Read and write**, pour créer un repo depuis le modèle ;
  - **Contents** : **Read and write**, pour lire et committer `public/slop.json` ;
  - **Metadata** passe en lecture seule d'office ; rien d'autre, et aucune permission d'organisation.

**Generate token**, puis copiez la valeur (`github_pat_…`) : GitHub ne la montre qu'une fois. Elle va dans `GITHUB_TOKEN`, dans le `.env` de production sur `poweredge` (et en local seulement si vous voulez vraiment créer des repos depuis votre machine).

**3. Vérifier.** Au prochain `/slop new`, les logs montrent `[github] Game repository created from the template`, puis `Manifest renamed, the first deploy is on its way`. En cas de problème, une ligne `ERROR [github] Could not create the game repository (…)` donne l'étape et le statut HTTP :

- **401** : jeton expiré ou mal copié ;
- **403** : permission manquante, jeton pas encore approuvé, ou organisation qui refuse les jetons fine-grained ;
- **404** sur `generate` : le propriétaire du jeton n'est pas `Slop-Cafe`, ou `GITHUB_TEMPLATE_REPO` est faux ;
- **422** sur `generate` : un repo de ce nom existe déjà (créé entre-temps) ou le nom est refusé.

`/slop new` réussit dans tous les cas : seul le repo manque, à créer alors à la main.

**4. Le renouveler.** GitHub envoie un e-mail quelques jours avant l'expiration. Notez la date dans votre agenda quand même : **Regenerate token** sur la page du jeton (mêmes permissions), remplacez `GITHUB_TOKEN` sur `poweredge`, puis `./deploy.sh` (ou `docker compose up -d`) pour relire le `.env`. Un jeton expiré ne casse rien d'autre que la création des repos (erreur 401 dans les logs).

### Le webhook du journal de bord (`GITHUB_WEBHOOK_SECRET`)

Les issues ouvertes et les PR mergées sur les repos des jeux s'écrivent dans le salon `logbook` de leur slop. Un seul webhook, au niveau de l'organisation, couvre tous les repos, présents et à venir : rien à refaire à chaque slop.

**1. Le secret.** `openssl rand -hex 32` : la valeur va dans `GITHUB_WEBHOOK_SECRET`, dans le `.env` de production sur `poweredge`, puis `./deploy.sh` (ou `docker compose up -d`) pour relire le `.env`.

**2. Le webhook.** **Settings** de l'organisation > **Webhooks** > **Add webhook** :

- **Payload URL** : `https://slop-cafe.lazone.at/api/github/webhook` ;
- **Content type** : `application/json` ;
- **Secret** : la valeur de `GITHUB_WEBHOOK_SECRET` ;
- **SSL verification** : activée ;
- **Which events would you like to trigger this webhook?** : **Let me select individual events**, cochez **Issues** et **Pull requests**, décochez **Pushes** ;
- **Active** : coché, puis **Add webhook**.

GitHub envoie aussitôt un `ping` : dans **Recent Deliveries**, il doit avoir reçu `204`.

**3. Ce que répond le backend.** Chaque livraison est signée par GitHub (en-tête `X-Hub-Signature-256`, HMAC-SHA256 du corps avec le secret) et vérifiée avant toute chose :

- `202` : une issue ouverte ou une PR mergée sur le repo enregistré d'un slop non archivé, annoncée dans son `logbook` ;
- `204` : rien à annoncer (ping, autre événement ou action, PR fermée sans merge, repo qui n'est celui d'aucun slop, slop archivé) ;
- `401` : signature absente ou fausse, le secret diffère entre GitHub et `poweredge` ;
- `503` : `GITHUB_WEBHOOK_SECRET` n'est pas défini sur `poweredge`.

Le repo d'une livraison est comparé à celui que `/slop new` a enregistré (`https://github.com/Slop-Cafe/<slug>` par défaut, ou l'option `repo`), sans tenir compte de la casse. Une livraison en échec se rejoue depuis **Recent Deliveries** > **Redeliver**.

## 9. Mise en ligne

La suite se passe sur `poweredge` : suivez [DEPLOY.md](DEPLOY.md), section « Premier déploiement ». Vous y écrirez le `.env` de production (mêmes variables qu'à l'étape 6, avec des secrets de production, sans `NODE_ENV`, `PORT`, `PUBLIC_URL` ni `DATA_DIR`), trancherez la découverte Traefik, puis lancerez `./deploy.sh`.

Cochez ensuite la checklist ci-dessous.

## Checklist de mise en ligne

À suivre dans l'ordre le jour du premier déploiement. Notez dans [DEPLOY.md](DEPLOY.md) tout ce qui a différé de la doc.

**Avant**

- [ ] Le DNS `slop-cafe.lazone.at` pointe vers lazone (`dig +short slop-cafe.lazone.at`).
- [ ] L'URI `https://slop-cafe.lazone.at/auth/discord/callback` est dans **OAuth2** > **Redirects** de l'application Discord (étape 3).
- [ ] Le bot est sur le serveur (étape 4) et les commandes sont enregistrées (étape 7).
- [ ] Aucun backend local n'est connecté avec le token de production (`npm run dev` arrêté partout).
- [ ] Le `.env` de production est sur `poweredge`, à côté de `docker-compose.yml`, en `chmod 600`, avec des secrets générés pour l'occasion.

**Découverte Traefik** ([DEPLOY.md](DEPLOY.md), « Découverte Traefik »)

- [ ] Les commandes de vérification ont été lancées sur `poweredge` : mode réseau de Traefik, ses réseaux, `providers.docker.network`, réseaux d'ayoka et de videoclub.
- [ ] La variante est choisie (A sans réseau, ou B réseau externe `traefik`), committée sur `main` si c'est la B, et le résultat noté dans DEPLOY.md.

**Déploiement**

- [ ] `./deploy.sh` est passé, et `docker compose ps` affiche `(healthy)`.
- [ ] `docker compose logs slop-cafe` : pas d'`Invalid configuration`, `Discord bot connected as …`, pas de `The bot is not a member of DISCORD_GUILD_ID`.
- [ ] `curl -s https://slop-cafe.lazone.at/health` répond `{"status":"ok",…}` à travers Traefik, avec `discord_bot`, `discord_oauth` (et `deepseek` si une clé est fournie) à `true`. Un 502 ou 504 : variante B ; un 404 : labels Traefik (voir le dépannage de DEPLOY.md).
- [ ] Le certificat est valide (pas d'alerte dans le navigateur).
- [ ] https://slop-cafe.lazone.at affiche la page d'accueil et le bouton « Rejoindre le Discord » mène au serveur Discord.
- [ ] « Se connecter avec Discord » ramène sur le site, connecté (`https://slop-cafe.lazone.at/api/me` renvoie votre nom).

**Le bot en production**

- [ ] Le bot est en ligne dans Discord.
- [ ] `/slop new` avec le rôle admin crée la catégorie, les quatre salons (`logbook` en lecture seule) et épingle la prémisse dans `game-design` ; sans le rôle, la commande est refusée. Avec une catégorie modèle, la nouvelle catégorie a ses permissions et aucun avertissement `Template category not found` n'apparaît dans les logs.
- [ ] Le bot lit les salons : un message posté dans `game-design` (et une réaction dessus) apparaît dans `/discussions`, avec son texte. Un texte vide veut dire que **Message Content Intent** n'est pas activé dans le portail (étape 2).

  ```sh
  read -rs AGENT_TOKEN && export AGENT_TOKEN
  curl -s -H "Authorization: Bearer $AGENT_TOKEN" "https://slop-cafe.lazone.at/api/slops/<slug>/discussions?channel=game-design"
  ```

- [ ] Les sondages passent : un sondage lancé par l'API apparaît dans `votes` ; le clore à la main par l'API fait poster le résultat dans `votes` (au bout de quelques secondes à quelques minutes, le temps que Discord finalise le décompte), et la décision apparaît dans `/decisions`.

  ```sh
  curl -s -X POST -H "Authorization: Bearer $AGENT_TOKEN" -H 'Content-Type: application/json' \
    -d '{"question":"Test de mise en ligne : ça marche ?","answers":["Oui","Évidemment"],"duration_hours":1}' \
    https://slop-cafe.lazone.at/api/slops/<slug>/polls
  curl -s -X POST -H "Authorization: Bearer $AGENT_TOKEN" https://slop-cafe.lazone.at/api/slops/<slug>/polls/<id>/end
  curl -s -H "Authorization: Bearer $AGENT_TOKEN" https://slop-cafe.lazone.at/api/slops/<slug>/decisions
  unset AGENT_TOKEN
  ```

- [ ] Le journal de bord est en place : chaque slop actif a un salon `logbook` dans sa catégorie (un slop créé avant ce salon le reçoit au démarrage du bot, avec l'historique de ses builds et de ses objectifs atteints, et la ligne `Logbook created for an existing slop` dans les logs ; un redémarrage n'en crée pas un second). Le webhook de l'organisation a reçu `204` au `ping` (étape 8), et une issue de test ouverte sur le repo d'un slop apparaît dans son `logbook`.


**Le jeu de démo jouable en ligne**

Le jeu de démo ([`examples/demo-clicker`](../examples/demo-clicker/README.md)) a pour slug `demo-clicker`, fixé dans son `slop.json`.

- [ ] Sur Discord : `/slop new slug:demo-clicker title:Demo Clicker premise:Remplir une tasse de café, une goutte à la fois. repo:https://github.com/Dam-Buty/slop-cafe`.
- [ ] Depuis un clone de ce repo, déployer la démo avec le `DEPLOY_TOKEN` de production, saisi sans écho pour qu'il ne reste pas dans l'historique du shell :

  ```sh
  cd examples/demo-clicker
  npm ci && npm run build
  read -rs DEPLOY_TOKEN && export DEPLOY_TOKEN
  SLOP_CAFE_URL=https://slop-cafe.lazone.at SLUG=demo-clicker scripts/deploy.sh
  unset DEPLOY_TOKEN
  ```

  Le script affiche `deploy: done, playable at https://slop-cafe.lazone.at/play/demo-clicker/b/<sha>/`.
- [ ] Le bot annonce le build dans `last-build` (lien, hash court, notes).
- [ ] https://slop-cafe.lazone.at/play/demo-clicker charge le jeu ; connecté avec Discord, 100 gouttes mènent à l'écran de fin, avec le classement « Plus rapides » où vous figurez.
- [ ] `/leaderboard slug:demo-clicker` affiche le même classement.
- [ ] `curl -s https://slop-cafe.lazone.at/api/slops/demo-clicker/goals` montre l'objectif `cups` à 1 au moins.
- [ ] Le générique : seuls les commits postérieurs à la création du slop comptent, il reste donc vide (« Le générique est en cours d'écriture… ») jusqu'à un déploiement qui en apporte. Ce n'est pas une panne.
- [ ] Une fois vérifié, `/slop archive slug:demo-clicker` si la démo ne doit pas rester parmi les slops actifs de la page d'accueil.

**Les jeux de la communauté**

- [ ] Le secret `DEPLOY_TOKEN` et la variable `SLOP_CAFE_URL` sont définis sur l'organisation Slop-Cafe (étape 8).
- [ ] Un premier slop suit la checklist « nouveau slop » de [GAMES.md](GAMES.md) (repo créé depuis `Slop-Cafe/slop-template`), et son workflow de déploiement passe au vert.

**Après**

- [ ] Une sauvegarde du volume est faite, et idéalement programmée ([DEPLOY.md](DEPLOY.md), « Sauvegarde du volume »).
