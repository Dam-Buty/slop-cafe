/**
 * What the bot says: pure functions from domain objects to Discord messages. User-facing text is in
 * French, like the community.
 * @module
 */

import { escapeMarkdown } from 'discord.js';
import type { GoalsResponse, LeaderboardResponse } from '../contracts/api.js';
import type { Achievement, BusEvents, GitHubItem } from '../contracts/bus.js';
import type { Build, ChannelKind, Slop } from '../contracts/community.js';
import type { Decision } from '../contracts/discussions.js';
import type { LeaderboardDefinition } from '../contracts/manifest.js';
import type { Embed, EmbedField, OutgoingMessage } from './adapter.js';

/** Discord limits we write against (https://discord.com/developers/docs/resources/message#embed-object-embed-limits). */
export const LIMITS = {
  channelName: 100,
  content: 2000,
  embedTitle: 256,
  embedDescription: 4096,
  fieldName: 256,
  fieldValue: 1024,
  fields: 25,
  footer: 2048,
  topic: 1024,
} as const;

/** Embed accent colour (a warm coffee brown). */
export const COLOR = 0xc0793a;
const COLOR_REACHED = 0x3ba55c;

/** Prefix of every slop category. */
export const CATEGORY_PREFIX = 'Slop of the week';

/** Name of the category of a slop: `Slop of the week 2026-50 · <title>`, cut to Discord's limit. */
export function categoryName(week: string, title: string): string {
  return truncate(`${CATEGORY_PREFIX} ${week} · ${title}`, LIMITS.channelName);
}

/** Topic of each channel created for a slop. */
export const CHANNEL_TOPICS: Record<ChannelKind, string> = {
  'game-design':
    'Toute la discussion du jeu : mécaniques, lore, progression, et les idées de trois heures du matin qui finissent en mécanique centrale. La prémisse est épinglée ici.',
  'last-build':
    'Le dernier build jouable, annoncé à chaque déploiement, et les objectifs de la communauté. Et vos retours de partie : bugs, records, longueurs, moments de grâce inattendus. C’est ici qu’on les poste.',
  votes: 'Les sondages qui décident de la suite. Ce qui sort d’ici atterrit dans les specs.',
  logbook:
    'Le journal de bord du jeu, tenu par le bot : builds, objectifs atteints, parties terminées, issues ouvertes, PR mergées. Lecture seule : pour en parler, direction game-design.',
};

/** Default game repository of a slop, by convention (see README, « Repos des jeux »). */
export function defaultRepoUrl(slug: string): string {
  return `https://github.com/Slop-Cafe/${slug}`;
}

/** The premise, posted and pinned in `game-design` when a slop is created. */
export function premiseMessage(slop: Slop, playUrl: string): OutgoingMessage {
  const lines = [
    `# ${slop.title}`,
    `**Slop of the week ${slop.week}**`,
    '',
    ...slop.premise.split('\n').map((line) => `> ${line}`),
    '',
  ];
  if (slop.repo_url) lines.push(`Repo du jeu : <${slop.repo_url}>`);
  lines.push(`Jouer (dès le premier build) : <${playUrl}>`);
  return { content: truncate(lines.join('\n'), LIMITS.content) };
}

/** Length of the short build hash shown in announcements. */
export const SHORT_HASH_LENGTH = 7;

/** Announcement posted in `last-build` on `build.deployed`: link, short hash, notes. */
export function buildMessage({
  slop,
  build,
  play_url,
}: BusEvents['build.deployed']): OutgoingMessage {
  const short = build.hash.slice(0, SHORT_HASH_LENGTH);
  const notes = build.notes?.trim();
  return {
    content: `Nouveau build de **${slop.title}** : ${play_url}`,
    embeds: [
      {
        title: truncate(`${slop.title} · build ${short}`, LIMITS.embedTitle),
        url: play_url,
        color: COLOR,
        description: truncate(
          notes ? notes : '_Pas de notes pour ce build._',
          LIMITS.embedDescription,
        ),
        footer: { text: `Build ${short} · les anciens builds restent jouables à leur adresse` },
      },
    ],
  };
}

/** State of the community goals of a slop. */
export function goalsMessage(slop: Slop, goals: GoalsResponse): OutgoingMessage {
  const embed: Embed = {
    title: truncate(`Objectifs communautaires · ${slop.title}`, LIMITS.embedTitle),
    color: COLOR,
  };
  if (goals.goals.length === 0) {
    embed.description =
      goals.build === null
        ? 'Pas encore d’objectif : ils arriveront avec le premier build.'
        : 'Le build actuel ne déclare aucun objectif communautaire.';
    return { embeds: [embed] };
  }
  const shown = goals.goals.slice(0, LIMITS.fields);
  embed.fields = shown.map(
    (goal): EmbedField => ({
      name: truncate(`${goal.reached ? '✅ ' : ''}${goal.title}`, LIMITS.fieldName),
      value: `${progressBar(goal.progress)} ${formatPercent(goal.progress)}\n${formatNumber(goal.value)} / ${formatNumber(goal.target)}`,
    }),
  );
  if (shown.every((goal) => goal.reached)) embed.color = COLOR_REACHED;
  const reached = goals.goals.filter((goal) => goal.reached).length;
  embed.footer = {
    text: `${reached}/${goals.goals.length} atteint(s) · build ${short(goals.build)}`,
  };
  return { embeds: [embed] };
}

/** A leaderboard as an embed. `others` are the other leaderboard ids of the slop, as a hint. */
export function leaderboardEmbed(
  slop: Slop,
  board: LeaderboardResponse,
  others: readonly LeaderboardDefinition[] = [],
): Embed {
  const { leaderboard, entries } = board;
  const lines = entries.map(
    (entry) =>
      `${rankLabel(entry.rank)} ${escapeMarkdown(entry.name)} · **${formatNumber(entry.value)}**`,
  );
  const scope = board.build ? `build ${short(board.build)}` : 'tous builds confondus';
  const footer = [scope];
  if (others.length > 0) footer.push(`autres : ${others.map((o) => o.id).join(', ')}`);
  return {
    title: truncate(`${leaderboard.title} · ${slop.title}`, LIMITS.embedTitle),
    color: COLOR,
    description: truncate(
      lines.length > 0
        ? lines.join('\n')
        : 'Personne au classement pour l’instant. Seuls les joueurs connectés avec Discord y figurent.',
      LIMITS.embedDescription,
    ),
    footer: { text: truncate(footer.join(' · '), LIMITS.footer) },
  };
}

/** Posted in `votes` when a poll of the agent is closed: its decision, binding for the specs. */
export function pollResultMessage(decision: Decision): OutgoingMessage {
  const question = escapeMarkdown(decision.question);
  const lines = [`🗳️ **Sondage clos** : ${question}`];
  const votes = (n: number) => `${formatNumber(n)} vote${n > 1 ? 's' : ''}`;
  if (decision.outcome === 'adopted') {
    const [winner] = decision.winners;
    lines.push(
      `La communauté a tranché : **${escapeMarkdown(winner?.text ?? '')}** (${votes(winner?.votes ?? 0)}). C’est désormais dans les specs.`,
    );
  } else if (decision.winners.length === 0) {
    lines.push('Personne n’a voté : pas de majorité, la question reste ouverte.');
  } else {
    const names = decision.winners.map((w) => `**${escapeMarkdown(w.text)}**`).join(', ');
    lines.push(
      `Égalité au sommet entre ${names} (${votes(decision.winners[0]?.votes ?? 0)} chacun) : pas de majorité. L’agent ne tranchera pas seul, la question reviendra.`,
    );
  }
  lines.push(
    decision.results.map((r) => `${escapeMarkdown(r.text)} · ${formatNumber(r.votes)}`).join('\n'),
  );
  lines.push(`<${decision.url}>`);
  return { content: truncate(lines.join('\n'), LIMITS.content) };
}

// ---------------------------------------------------------------------------
// Logbook (#38)
// ---------------------------------------------------------------------------

/** One line of a slop's `logbook`. */
export type LogbookEntry =
  | { kind: 'build'; build: Build; play_url: string }
  | { kind: 'achievement'; achievement: Achievement }
  | { kind: 'issue'; issue: GitHubItem }
  | { kind: 'pull_request'; pull_request: GitHubItem };

/** Longest excerpt of build notes or GitHub title in a logbook line. */
const LOGBOOK_EXCERPT = 200;

/** First line posted in the `logbook` of a new slop. */
export function logbookOpenedMessage(slop: Slop): OutgoingMessage {
  return {
    content: `📖 Journal de bord de **${escapeMarkdown(slop.title)}**, jour 1. Tout ce qui arrive au jeu s’écrira ici, à l’encre indélébile.`,
  };
}

/** First line of a `logbook` created after the fact, before the history is reposted. */
export function logbookCatchUpMessage(slop: Slop): OutgoingMessage {
  return {
    content: `📖 Journal de bord de **${escapeMarkdown(slop.title)}**, reconstitué d’après les archives. Ce qui s’est passé jusqu’ici :`,
  };
}

/**
 * A logbook line: one short sentence, with its link. `at` (ISO 8601), for history reposted after the
 * fact, adds the original date as a Discord timestamp (shown in each reader's time zone).
 */
export function logbookMessage(
  entry: LogbookEntry,
  options: { at?: string } = {},
): OutgoingMessage {
  let line = logbookLine(entry);
  if (options.at) line += ` · <t:${Math.floor(Date.parse(options.at) / 1000)}:f>`;
  return { content: truncate(line, LIMITS.content) };
}

function logbookLine(entry: LogbookEntry): string {
  switch (entry.kind) {
    case 'build': {
      const short = entry.build.hash.slice(0, SHORT_HASH_LENGTH);
      const notes = entry.build.notes?.trim().split('\n')[0]?.trim();
      const excerpt = notes ? ` « ${excerptOf(notes)} »` : '';
      return `🚀 Build \`${short}\` sorti du four, encore fumant :${excerpt} <${entry.play_url}>`;
    }
    case 'achievement':
      return achievementLine(entry.achievement);
    case 'issue': {
      const { number, title, author, url } = entry.issue;
      return `📮 Issue #${number} ouverte par **${escapeMarkdown(author)}** : « ${excerptOf(title)} ». Le jeu a reçu du courrier. <${url}>`;
    }
    case 'pull_request': {
      const { number, title, author, url } = entry.pull_request;
      return `🔀 PR #${number} de **${escapeMarkdown(author)}** mergée : « ${excerptOf(title)} ». Le jeu vient de se greffer un nouvel organe. <${url}>`;
    }
  }
}

function achievementLine(achievement: Achievement): string {
  if (achievement.kind === 'goal') {
    const { goal, value } = achievement;
    return `🏆 Objectif communautaire atteint : **${escapeMarkdown(goal.title)}** (${formatNumber(value)} / ${formatNumber(goal.target)}). Les lois de la physique ont porté plainte, la communauté a gagné.`;
  }
  // No ping: mentions are never resolved (allowedMentions), the client still shows the name.
  const who = achievement.player_name
    ? `**${escapeMarkdown(achievement.player_name)}**`
    : `<@${achievement.player}>`;
  return `🎉 ${who} a terminé le jeu en ${formatDuration(achievement.duration_s)}. Une légende de plus au comptoir.`;
}

function excerptOf(text: string): string {
  return escapeMarkdown(truncate(text.replace(/\s+/g, ' ').trim(), LOGBOOK_EXCERPT));
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

const numberFormat = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });
const compactFormat = new Intl.NumberFormat('fr-FR', {
  notation: 'compact',
  maximumFractionDigits: 2,
});

/** `1234.5` → `1 234,5`; from a million on, compact (`3,2 Md`). Incremental games get big fast. */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  return Math.abs(value) >= 1e6 ? compactFormat.format(value) : numberFormat.format(value);
}

/** `0.4567` → `45 %`, never `100 %` before the goal is actually reached. */
export function formatPercent(progress: number): string {
  const clamped = Math.min(1, Math.max(0, progress));
  const percent = clamped < 1 ? Math.min(99, Math.floor(clamped * 100)) : 100;
  return `${percent} %`;
}

/** A 10-cell text progress bar. */
export function progressBar(progress: number, cells = 10): string {
  const clamped = Math.min(1, Math.max(0, progress));
  const filled = clamped < 1 ? Math.min(cells - 1, Math.floor(clamped * cells)) : cells;
  return '▰'.repeat(filled) + '▱'.repeat(cells - filled);
}

/** `42` → `42 s`, `725` → `12 min 05 s`, `3720` → `1 h 02 min`, `93600` → `1 j 2 h`. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const pad = (n: number) => String(n).padStart(2, '0');
  if (total < 60) return `${total} s`;
  if (total < 3600) return `${Math.floor(total / 60)} min ${pad(total % 60)} s`;
  if (total < 86_400)
    return `${Math.floor(total / 3600)} h ${pad(Math.floor((total % 3600) / 60))} min`;
  return `${Math.floor(total / 86_400)} j ${Math.floor((total % 86_400) / 3600)} h`;
}

function rankLabel(rank: number): string {
  return ['🥇', '🥈', '🥉'][rank - 1] ?? `**${rank}.**`;
}

function short(hash: string | null): string {
  return hash ? hash.slice(0, SHORT_HASH_LENGTH) : '-';
}

/** Cuts `text` to `max` characters, with an ellipsis. */
export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
