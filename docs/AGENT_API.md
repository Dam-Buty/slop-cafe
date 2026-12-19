# API de l'agent du slop

Chaque slop aura un agent qui rédige les specs du jour à partir des discussions de la communauté. Il ne parle pas à Discord : il passe par cette API du backend, et le bot reste la seule identité Discord. L'agent peut **lire** tout ce qui se dit dans les salons du slop et **lancer des sondages** dans `votes`. Rien d'autre : aucune route ne permet de faire poster un message libre au bot.

Les résultats des sondages sont **contraignants** : un sondage clos devient une décision, que l'agent applique dans les specs. Une égalité au premier rang donne une décision « sans majorité », que l'agent ne tranche pas seul.

## Authentification

Toutes les routes demandent `Authorization: Bearer <AGENT_TOKEN>` (variable `AGENT_TOKEN`, voir [SETUP.md](SETUP.md), étape 6). Sans jeton ou avec un mauvais : `401`. Ce jeton est distinct d'`API_READ_TOKEN` (lecture des événements des jeux), puisqu'il permet d'écrire.

```sh
curl -H "Authorization: Bearer $AGENT_TOKEN" https://slop-cafe.lazone.at/api/slops/empty-a-black-hole/discussions
```

Les erreurs suivent le format commun `{ "error": { "code", "message" } }` : `400` (paramètre invalide), `401`, `404` (slop ou sondage inconnu), `409` (conflit, voir chaque route), `503` (bot Discord arrêté ou injoignable). Les dates sont des chaînes ISO 8601 en UTC.

## Lire les discussions

`GET /api/slops/:slug/discussions?channel=&since=&limit=&cursor=`

Les messages des trois salons de discussion du slop (`game-design` pour toute la discussion du jeu, `last-build` pour les annonces de builds et les retours de partie, `votes` pour les sondages) et de leurs fils, avec leurs réactions, **dans l'ordre chronologique**. Les messages du bot (prémisse, annonces de builds, sondages, résultats) en font partie, avec `author.bot: true`.

Le quatrième salon, `logbook`, n'y est pas : c'est le journal de bord que le bot tient seul (builds, objectifs atteints, parties terminées, issues et PR du repo), en lecture seule pour les joueurs. Rien à y apprendre sur ce que veut la communauté : il n'est ni lu ni servi.

| Paramètre | Défaut | |
|---|---|---|
| `channel` | tous | un salon : `game-design`, `last-build` ou `votes`. Un autre nom, `logbook` compris, renvoie `400`. |
| `since` | — | date ISO 8601 : seulement les messages créés à partir de cette date. |
| `limit` | 50 | de 1 à 200. |
| `cursor` | — | le `next_cursor` de la page précédente. |

```json
{
  "messages": [
    {
      "id": "1316000000000000001",
      "channel": "game-design",
      "thread_id": null,
      "author": { "id": "100000000000000001", "name": "Alice", "bot": false },
      "content": "Et si la cuillère pouvait être améliorée ?",
      "created_at": "2026-12-09T12:00:00.000Z",
      "edited_at": null,
      "deleted_at": null,
      "reply_to": null,
      "attachments": [
        {
          "id": "1316000000000000900",
          "filename": "schema.png",
          "content_type": "image/png",
          "size": 48213,
          "width": 800,
          "height": 600,
          "url": "https://slop-cafe.lazone.at/api/slops/empty-a-black-hole/attachments/1316000000000000001/1316000000000000900"
        }
      ],
      "reactions": [{ "emoji": "🥄", "count": 2, "users": ["100000000000000002", "100000000000000003"] }]
    }
  ],
  "next_cursor": "WyIyMDI2LTEyLTA5VDEyOjAwOjAwLjAwMFoiLCIxMzE2MDAwMDAwMDAwMDAwMDAxIl0"
}
```

- `next_cursor` vaut `null` sur la dernière page. Pour suivre une conversation au fil de l'eau, gardez le dernier curseur et repartez de lui : il désigne une position, pas un message, et reste valable même si ce message est supprimé.
- `thread_id` : le message a été posté dans un fil du salon `channel`.
- `reply_to` : l'id du message auquel il répond.
- `deleted_at` : le message a été supprimé dans Discord. Il reste à sa place comme trace, mais **sans son contenu** ni ses pièces jointes : la personne qui l'a supprimé ne voulait plus qu'on le lise.
- `edited_at` : la date de la dernière édition ; `content` est le texte actuel.
- `attachments` : les fichiers joints au message, avec ce que Discord en dit : `content_type` (type MIME), `size` (octets), `width` et `height` (pixels, images et vidéos seulement). Chacun vaut `null` quand il est inconnu, ce qui est le cas des pièces jointes enregistrées avant que ces métadonnées soient conservées. Le fichier se télécharge par son `url` (voir [Pièces jointes](#pièces-jointes)).
- Les émojis personnalisés s'écrivent `<:nom:id>`.
- Un slop archivé n'est plus suivi, mais son historique reste lisible.

## Pièces jointes

`GET /api/slops/:slug/attachments/:message/:attachment`

Le contenu d'une pièce jointe. C'est l'`url` que donne chaque entrée d'`attachments`, à appeler avec le même jeton :

```sh
curl -sH "Authorization: Bearer $AGENT_TOKEN" -o schema.png "<url>"
```

Les liens du CDN de Discord sont signés et expirent au bout d'environ 24 h. Le backend n'en garde donc aucun : à chaque requête, le bot relit le message dans Discord pour obtenir un lien frais, puis renvoie le fichier. Le lien de l'API, lui, n'expire pas.

- `Content-Type` : celui du CDN de Discord. `Content-Disposition: inline` porte le nom du fichier.
- `404` : slop, message ou pièce jointe inconnu, message supprimé (dans la base ou dans Discord entre-temps), ou pièce jointe retirée par une édition.
- `503` : bot Discord arrêté, Discord ou son CDN injoignable. Réessayer plus tard.

Rien n'est stocké côté backend : un fichier supprimé dans Discord n'est plus servi.

## Sondages

### Lancer un sondage

`POST /api/slops/:slug/polls`

```json
{
  "question": "Que trouve-t-on au fond du trou noir ?",
  "answers": ["Une cuillère plus grande", "Un autre trou noir", "Le service client"],
  "duration_hours": 24,
  "allow_multiselect": false
}
```

| Champ | | Limites (celles de Discord) |
|---|---|---|
| `question` | obligatoire | 1 à 300 caractères. |
| `answers` | obligatoire | 2 à 10 réponses distinctes, de 1 à 55 caractères. |
| `duration_hours` | 24 par défaut | entier de 1 à 768 (32 jours). |
| `allow_multiselect` | `false` par défaut | plusieurs réponses par membre. |

Le bot publie un **sondage Discord natif** dans `votes` et répond `201` avec le sondage :

```json
{
  "poll": {
    "id": "1316000000000000042",
    "url": "https://discord.com/channels/<serveur>/<votes>/1316000000000000042",
    "question": "Que trouve-t-on au fond du trou noir ?",
    "answers": [
      { "id": 1, "text": "Une cuillère plus grande", "votes": 0, "voters": [] },
      { "id": 2, "text": "Un autre trou noir", "votes": 0, "voters": [] },
      { "id": 3, "text": "Le service client", "votes": 0, "voters": [] }
    ],
    "allow_multiselect": false,
    "duration_hours": 24,
    "status": "open",
    "created_at": "2026-12-09T12:00:00.000Z",
    "expires_at": "2026-12-10T12:00:00.000Z",
    "end_requested_at": null,
    "closed_at": null
  }
}
```

L'`id` du sondage est celui du message Discord. Refus : `409` si le slop est archivé ou n'a pas de salon `votes` (supprimé à la main, ou slop créé avant ce salon) ; `503` si le bot ne tourne pas ou si Discord refuse.

### Suivre les sondages

`GET /api/slops/:slug/polls` : tous les sondages lancés par l'API, ouverts et clos, du plus récent au plus ancien, avec les votes (`votes`, `voters`). Pendant le sondage, les votes sont suivis en direct ; à la clôture, ce sont les chiffres définitifs de Discord.

Seuls les sondages lancés par l'API sont suivis et deviennent des décisions. Un sondage posté à la main dans Discord n'est qu'un message de la discussion.

### Clore un sondage avant la fin

`POST /api/slops/:slug/polls/:id/end` : le bot met fin au sondage dans Discord et répond `200` avec le sondage, qui a un `end_requested_at`. `409` s'il est déjà clos, `404` s'il n'existe pas pour ce slop.

Le sondage passe à `status: "closed"` quand Discord a **finalisé** le décompte : en général quelques secondes après la fin, parfois quelques minutes. Il en va de même à l'expiration.

## Décisions

À la clôture (expiration ou fin anticipée), le bot enregistre la décision et poste le résultat dans `votes`.

`GET /api/slops/:slug/decisions` : les décisions, de la plus récente à la plus ancienne.

```json
{
  "decisions": [
    {
      "poll_id": "1316000000000000042",
      "url": "https://discord.com/channels/<serveur>/<votes>/1316000000000000042",
      "question": "Que trouve-t-on au fond du trou noir ?",
      "outcome": "adopted",
      "winners": [{ "id": 2, "text": "Un autre trou noir", "votes": 2 }],
      "results": [
        { "id": 1, "text": "Une cuillère plus grande", "votes": 0 },
        { "id": 2, "text": "Un autre trou noir", "votes": 2 },
        { "id": 3, "text": "Le service client", "votes": 1 }
      ],
      "total_votes": 3,
      "decided_at": "2026-12-10T12:00:41.000Z"
    }
  ]
}
```

| `outcome` | Quand | Ce que fait l'agent |
|---|---|---|
| `adopted` | une réponse a strictement plus de votes que toutes les autres (`winners` en a une). | il l'applique dans les specs. |
| `no_majority` | plusieurs réponses à égalité en tête (`winners` les liste), ou personne n'a voté (`winners` vide). | il ne tranche pas : il peut relancer un sondage, reformulé ou limité aux ex aequo. |

`total_votes` est la somme des voix : dans un sondage à choix multiples, un membre compte une fois par réponse cochée.

## Ce que le backend lit, et quand

- **En direct** : création, édition, suppression des messages, ajout et retrait des réactions, votes. Tout ce qui n'est pas dans un salon d'un slop suivi (ou un de ses fils) est ignoré, `logbook` aussi.
- **Au démarrage** : le backend relit l'historique de chaque salon et fil des slops suivis, à partir du dernier message connu, pour rattraper ce qui s'est dit pendant qu'il était arrêté. Il rafraîchit aussi les votes des sondages ouverts et clôt ceux qui se sont terminés entre-temps.
- **Toutes les 5 minutes**, les sondages ouverts dont l'échéance est passée, ou dont la fin a été demandée, sont relus dans Discord et clos si leur décompte est finalisé.

Limites connues : le rattrapage ne relit que les messages postés après le dernier message connu. Une édition, une suppression ou une réaction faite pendant l'arrêt sur un message **déjà connu** n'est pas rattrapée. Il lit au plus 5 000 messages par salon et par démarrage, et les 100 fils archivés les plus récents de chaque salon.
