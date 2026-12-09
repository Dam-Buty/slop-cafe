# Déploiement sur lazone

La première instance de slop-cafe tourne sur le homelab lazone (hôte `poweredge`), derrière le Traefik déjà en place, sur **https://slop-cafe.lazone.at**.

Un seul conteneur fait tout : serveur HTTP (accueil, API, builds des jeux) et bot Discord. Le bot n'ouvre que des connexions sortantes : pas de port publié, pas de `network_mode: host`. Traefik est le seul point d'entrée.

| Fichier | Rôle |
|---|---|
| `Dockerfile` | build multi-stage : compilation TypeScript, puis image Node 24 slim avec `dist/` et les dépendances de production. Tourne en utilisateur `node` (non root). |
| `docker-compose.yml` | le service `slop-cafe`, ses labels Traefik, le volume `slop-cafe-data`, le healthcheck sur `/health`. |
| `deploy.sh` | met à jour et redéploie, uniquement sur `poweredge`. |
| `.env` | les secrets, à côté de `docker-compose.yml`. Gitignoré, jamais copié dans l'image. |

Les données (`community.db`, `events.db` avec leurs fichiers `-wal` et `-shm`, et les builds des jeux dans `builds/:slug/:hash/`) vivent dans le volume nommé `slop-cafe_slop-cafe-data`, monté sur `/app/data`. Elles survivent aux rebuilds, aux `docker compose down` et aux redéploiements. Seul `docker compose down -v` (ou `docker volume rm`) les efface : ne le lancez jamais sur `poweredge`.

Les migrations SQL sont appliquées automatiquement au démarrage du conteneur.

## Découverte Traefik : à vérifier avant le premier déploiement

> **Vérifié le 2026-12-09 : variante A.** Sur `poweredge` (NixOS), Traefik 3.6 n'est pas un conteneur mais un service systemd de l'hôte (`traefik.service`, config dans `/run/traefik/config.toml`). Il lit les labels par le socket Docker et joint chaque conteneur sur son réseau par défaut (`ayoka_default` pour ayoka), sans réseau partagé. Les commandes ci-dessous qui cherchent un conteneur Traefik ne renvoient donc rien. La configuration livrée convient telle quelle. L'instance vit dans `~/services/experiments/slop-cafe`, à côté d'ayoka.

Les services de lazone ne font pas tous pareil : le compose d'ayoka ne déclare aucun réseau, celui de videoclub rejoint un réseau externe `traefik`. Selon la configuration de Traefik, un conteneur qui n'est pas sur le bon réseau est bien vu (les labels sont lus via le socket Docker) mais injoignable : Traefik répond alors **504 Gateway Timeout** ou **502 Bad Gateway**.

Le `docker-compose.yml` livré suit le brief et ayoka : **pas de réseau déclaré** (variante A). La variante B est prête, en commentaire.

### Vérifier sur `poweredge`

```sh
# Le conteneur Traefik
TRAEFIK=$(docker ps --filter ancestor=traefik --format '{{.Names}}' | head -1); echo "$TRAEFIK"
# (si vide : docker ps | grep -i traefik)

# 1. Traefik tourne-t-il en mode réseau hôte ?
docker inspect "$TRAEFIK" --format '{{.HostConfig.NetworkMode}}'

# 2. À quels réseaux est-il connecté ?
docker inspect "$TRAEFIK" --format '{{range $n, $_ := .NetworkSettings.Networks}}{{$n}} {{end}}'

# 3. Impose-t-il un réseau aux conteneurs (providers.docker.network) ?
docker inspect "$TRAEFIK" --format '{{json .Args}}' | tr ',' '\n' | grep -i network
# ...et dans sa configuration statique s'il en a une (traefik.yml / traefik.toml) :
#   grep -rn -i network <dossier de config de traefik>

# 4. Comment font les services qui marchent déjà ?
docker network ls | grep -i traefik
docker ps --format '{{.Names}}' | grep -i -E 'ayoka|videoclub' | while read c; do
  echo "$c: $(docker inspect "$c" --format '{{range $n, $_ := .NetworkSettings.Networks}}{{$n}} {{end}}')"
done
```

### Choisir la variante

**Variante A, sans réseau (configuration livrée).** À garder si Traefik est en `network_mode: host` (réponse `host` à la question 1), ou s'il joint les conteneurs par leur réseau par défaut comme il le fait pour ayoka. Rien à modifier.

**Variante B, réseau externe `traefik`.** À choisir si Traefik est sur un réseau `traefik` (question 2), s'il impose `providers.docker.network=traefik` (question 3), ou si ayoka n'est joignable que parce qu'il est aussi branché sur ce réseau. Dans `docker-compose.yml`, décommentez :

```yaml
services:
  slop-cafe:
    labels:
      # ... labels existants, plus :
      - "traefik.docker.network=traefik"
    networks:
      - traefik

networks:
  traefik:
    external: true
```

Le service n'est alors que sur le réseau `traefik` (il ne fait que des connexions sortantes, il n'a besoin de parler à aucun autre conteneur). Le label `traefik.docker.network` évite toute ambiguïté si on lui ajoute un jour un second réseau.

**En cas de doute**, déployez en variante A et testez (voir « Vérifier » plus bas) : un 504 ou un 502 sur `https://slop-cafe.lazone.at/health` alors que `docker compose ps` affiche `healthy` signifie que Traefik ne joint pas le conteneur ; passez en variante B et relancez `docker compose up -d`. Un 404 signifie au contraire que Traefik ne voit pas le routeur (labels, `exposedByDefault`, entrypoint `websecure` ou resolver `letsencrypt` nommés autrement : comparez avec les labels d'ayoka).

Une fois tranché, committez la variante retenue sur `main` (sinon `deploy.sh`, qui fait `git pull --ff-only`, refusera de tourner sur une copie modifiée qui diverge) et notez le résultat ici.

## Premier déploiement

Prérequis sur `poweredge` : Docker avec le plugin Compose v2, git, un accès au repo, et l'enregistrement DNS `slop-cafe.lazone.at` vers lazone (le certificat est demandé par Traefik au premier accès, via le resolver `letsencrypt`).

1. **Cloner le repo** à côté des autres services :

   ```sh
   git clone https://github.com/Dam-Buty/slop-cafe.git
   cd slop-cafe
   ```

2. **Écrire le `.env`** à partir de `.env.example` (le détail de chaque variable et où la trouver est dans `docs/SETUP.md`) :

   ```sh
   cp .env.example .env
   chmod 600 .env
   ```

   En production, l'application refuse de démarrer s'il manque l'une de ces variables, et liste toutes celles qui manquent dans les logs :

   - `SESSION_SECRET` (32 caractères au moins : `openssl rand -hex 32`), `DEPLOY_TOKEN`, `API_READ_TOKEN` et `AGENT_TOKEN` (16 caractères au moins) ;
   - `DISCORD_TOKEN`, `DISCORD_APP_ID`, `DISCORD_GUILD_ID`, `DISCORD_ADMIN_ROLE_ID`, `DISCORD_CLIENT_SECRET`.

   Facultatives : `DISCORD_INVITE_URL`, `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`, `LOG_LEVEL`.

   Inutile de renseigner `NODE_ENV`, `DATA_DIR`, `PORT` et `PUBLIC_URL` : `docker-compose.yml` les fixe (`production`, `/app/data`, `3000`, `https://slop-cafe.lazone.at`) et ses valeurs l'emportent sur celles du `.env`.

3. **Déclarer l'URL de redirection OAuth** dans le portail développeur Discord (OAuth2 > Redirects) : `https://slop-cafe.lazone.at/auth/discord/callback`.

4. **Trancher la découverte Traefik** (section précédente).

5. **Déployer** :

   ```sh
   ./deploy.sh
   ```

   Le script refuse de tourner ailleurs que sur `poweredge` et s'arrête si `.env` manque. Il se place sur `main`, fait `git pull --ff-only`, `docker compose build`, `docker compose up -d --remove-orphans`, puis affiche `docker compose ps`.

6. **Enregistrer les commandes slash** sur le serveur Discord (une fois, puis après chaque changement des commandes) :

   ```sh
   docker compose exec slop-cafe node dist/discord/register.js
   ```

   La commande affiche aussi l'URL d'invitation du bot.

### Vérifier

```sh
docker compose ps                               # STATUS : Up ... (healthy)
docker compose exec slop-cafe node -e "fetch('http://127.0.0.1:3000/health').then(r => r.text()).then(console.log)"
curl -s https://slop-cafe.lazone.at/health      # à travers Traefik
```

`/health` renvoie `{"status":"ok",...}` avec l'état des intégrations (`discord_bot`, `discord_oauth`, `deepseek`). Le serveur HTTP reste en ligne même si Discord ou DeepSeek sont injoignables : vérifiez les logs pour savoir si le bot est bien connecté.

## Mises à jour

```sh
cd ~/slop-cafe   # ou l'emplacement du clone
./deploy.sh
```

Le conteneur est recréé avec la nouvelle image ; le volume, donc les bases et les builds des jeux, est conservé. Les nouvelles migrations s'appliquent au démarrage. Le service est indisponible quelques secondes pendant la recréation.

Les migrations ne se défont pas : avant une mise à jour qui en contient (`src/*/migrations/`), faites une sauvegarde.

**Revenir à une version précédente** (sans migration entre les deux) :

```sh
git checkout <sha>
docker compose build && docker compose up -d --remove-orphans
```

Le prochain `./deploy.sh` revient sur `main`.

## Sauvegarde du volume

Tout l'état du service est dans le volume `slop-cafe_slop-cafe-data`. Les jeux eux-mêmes sont reconstructibles depuis leurs repos, mais les bases ne le sont pas.

### Sauvegarde complète (recommandée)

Le conteneur est arrêté quelques secondes pour que les fichiers SQLite (et leurs `-wal`) soient cohérents :

```sh
mkdir -p ~/backups/slop-cafe
docker compose stop slop-cafe
docker run --rm \
  -v slop-cafe_slop-cafe-data:/data:ro \
  -v ~/backups/slop-cafe:/backup \
  alpine tar czf "/backup/slop-cafe-data-$(date +%Y%m%d-%H%M%S).tgz" -C /data .
docker compose start slop-cafe
```

L'archive contient les deux bases et tous les builds des jeux. Pour une sauvegarde régulière, ces quatre lignes peuvent aller dans un cron de `poweredge`.

### Sauvegarde à chaud des bases seules

Sans arrêter le service, avec l'API de sauvegarde de SQLite (via `better-sqlite3`, présent dans l'image) :

```sh
docker compose exec slop-cafe node --input-type=module -e "
import Database from 'better-sqlite3';
for (const name of ['community', 'events']) {
  const db = new Database('/app/data/' + name + '.db', { readonly: true });
  await db.backup('/app/data/backup-' + name + '.db');
  db.close();
}"
mkdir -p ~/backups/slop-cafe
docker compose cp slop-cafe:/app/data/backup-community.db ~/backups/slop-cafe/community-$(date +%Y%m%d).db
docker compose cp slop-cafe:/app/data/backup-events.db ~/backups/slop-cafe/events-$(date +%Y%m%d).db
docker compose exec slop-cafe rm /app/data/backup-community.db /app/data/backup-events.db
```

Les builds des jeux (`/app/data/builds`) ne sont pas inclus : utilisez la sauvegarde complète pour eux.

### Restauration

```sh
docker compose stop slop-cafe
docker run --rm \
  -v slop-cafe_slop-cafe-data:/data \
  -v ~/backups/slop-cafe:/backup:ro \
  alpine sh -c 'rm -rf /data/* && tar xzf /backup/<archive>.tgz -C /data && chown -R 1000:1000 /data'
docker compose start slop-cafe
```

Le `chown` rend les fichiers à l'utilisateur `node` (uid 1000) de l'image.

## Logs

```sh
docker compose logs -f --tail=200 slop-cafe     # suivre en direct
docker compose logs --since=1h slop-cafe        # la dernière heure
docker compose logs slop-cafe | grep -E 'ERROR|WARN'
```

Une ligne par message : horodatage, niveau, module entre crochets, puis un contexte JSON. Au démarrage, les avertissements listent les intégrations désactivées (DeepSeek sans clé, invitation Discord absente). `LOG_LEVEL=debug` dans `.env` (puis `docker compose up -d`) rend les logs plus bavards.

Les logs sont limités par Docker à 5 fichiers de 10 Mo (`logging` dans `docker-compose.yml`), et ils sont perdus quand le conteneur est recréé.

## Dépannage

| Symptôme | Piste |
|---|---|
| Le conteneur redémarre en boucle | `docker compose logs slop-cafe` : en général `Invalid configuration`, suivi de la liste des variables manquantes ou invalides dans `.env`. |
| `healthy` dans `docker compose ps` mais 502 ou 504 depuis l'extérieur | Traefik ne joint pas le conteneur : voir « Découverte Traefik », variante B. |
| 404 de Traefik | Traefik ne voit pas le routeur : labels, nom de l'entrypoint ou du resolver différents de ceux d'ayoka. |
| Erreur de certificat | DNS de `slop-cafe.lazone.at` absent ou pas encore propagé, ou limite de Let's Encrypt : voir les logs de Traefik. |
| Le bot n'apparaît pas en ligne | `docker compose logs slop-cafe \| grep discord` : token invalide, ou intents non activés dans le portail Discord. Le site reste en ligne. |
| `deploy.sh` refuse le `git pull` | La copie de `poweredge` a des modifications locales ou diverge de `main` : `git status`, puis committez ou annulez. |
