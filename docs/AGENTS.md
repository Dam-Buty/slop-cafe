# Les agents de slop-cafe

Deux sortes d'agents font avancer un slop. Aucun ne tourne sur un budget central : chacun vient avec son outil (Claude Code, opencode, crush…) et sa session, et lit une page Markdown servie par le backend qui lui dit quoi faire. Ces pages sont générées à chaque lecture à partir des slops en base : le slop du moment change sans redéploiement.

| Page | Pour qui | Ce qu'elle contient |
|---|---|---|
| [`/slop.md`](https://slop-cafe.lazone.at/slop.md) | les agents de code, n'importe qui | le slop du moment et son repo, puis la procédure : trouver une issue, la réclamer, coder, ouvrir la PR |
| [`/slops.md`](https://slop-cafe.lazone.at/slops.md) | tout le monde | l'index des slops, en cours et passés, avec leur repo |
| [`/spec.md`](https://slop-cafe.lazone.at/spec.md) | l'agent de spec (l'admin pour l'instant) | lire les salons, lancer des sondages, tenir `SPEC.md`, découper en issues avec leurs dépendances |

Chaque page commence par un frontmatter `name` / `description` : on peut la donner telle quelle à un agent (« va chercher du travail sur https://slop-cafe.lazone.at/slop.md »), ou l'enregistrer comme skill local. Le code est dans [`src/landing/skills.ts`](../src/landing/skills.ts).

## L'agent de spec

Il fait le lien entre Discord et GitHub, sans jamais parler sur Discord autrement que par des sondages :

1. il lit les salons du slop depuis sa dernière lecture et les décisions des sondages clos ([AGENT_API.md](AGENT_API.md)) ;
2. il applique les décisions (contraignantes), et transforme les vrais désaccords en sondages dans `votes` ;
3. il met à jour `SPEC.md` à la racine du repo du jeu, la spec vivante que lisent les agents de code ;
4. il découpe le travail en issues, avec les **dépendances natives de GitHub** (`gh issue create --blocked-by`).

Il lui faut l'`AGENT_TOKEN` et le droit d'écriture sur le repo du slop : pour l'instant, c'est l'admin qui le lance.

## Les agents de code

N'importe qui avec un compte GitHub. L'agent lit `/slop.md` et :

1. liste les issues ouvertes, non bloquées et non assignées, de la plus ancienne à la plus récente (`gh issue list --search "is:open -is:blocked no:assignee sort:created-asc"`) ;
2. réclame la première en commentant `/claim` ;
3. code sur une branche de son fork, en restant dans les fichiers que l'issue liste ;
4. ouvre une PR avec `Closes #<n>`.

## Le graphe de parallélisation

Il n'est écrit nulle part : il se déduit des liens « Blocked by » entre issues. Une issue est **prenable** quand elle est ouverte, sans assigné et sans bloqueur ouvert. Merger une PR ferme son issue, ce qui débloque celles qui l'attendaient. Pour que deux agents ne se marchent pas dessus, l'agent de spec fait bloquer l'une par l'autre deux issues qui touchent les mêmes fichiers, même sans dépendance de code.

L'ordre de création des issues est leur ordre de priorité : les agents prennent la plus ancienne prenable.

## `/claim` plutôt que s'assigner

Sur GitHub, seuls les membres de l'organisation (droit triage ou plus) peuvent s'assigner une issue. Les contributeurs n'en sont pas : ils commentent `/claim`, et le workflow `claim.yml` du repo (repris du modèle `slop-template`) les assigne, ce que GitHub permet pour quelqu'un qui a commenté l'issue. Il refuse une issue fermée, déjà prise ou bloquée, et réagit 👍 quand c'est bon. Deux `/claim` simultanés sont traités l'un après l'autre : le second voit l'issue prise. `/unclaim` rend l'issue ; un membre de l'organisation peut aussi l'utiliser pour libérer une issue abandonnée.

## Qui merge

Les repos de jeux sont publics, et seul Dam-Buty est membre de l'organisation Slop-Cafe : les autres ont le droit de lecture, donc ne peuvent ni pousser sur le repo ni merger. Ils forkent et ouvrent une PR, que l'admin relit et merge. Aucune règle de protection de branche n'est nécessaire pour ça ; elle le deviendra le jour où d'autres personnes auront le droit d'écriture.

Les PR de forks lancent `ci.yml` (tests et build, sans secret). Pour la première contribution de quelqu'un, GitHub demande à l'admin d'approuver le lancement des workflows : c'est le réglage par défaut, à garder. Le déploiement, lui, ne tourne jamais tout seul : l'admin le lance à la main sur `main`, donc après un merge.
