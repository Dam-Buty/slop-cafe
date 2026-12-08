/**
 * What the bot says: pure functions from domain objects to Discord messages. User-facing text is in
 * French, like the community.
 * @module
 */

import { escapeMarkdown } from 'discord.js';
import type { GoalsResponse, LeaderboardResponse } from '../contracts/api.js';
import type { BusEvents } from '../contracts/bus.js';
import type { ChannelKind, Slop } from '../contracts/community.js';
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
    'La vision du jeu : ce qu’on veut ressentir en y jouant. La prémisse est épinglée.',
  scenario: 'L’histoire, le ton, les personnages, les textes du jeu.',
  mechanics: 'Ce qu’on clique, ce qu’on achète, ce qui grossit.',
  progression: 'Paliers, rythme, équilibrage : combien de temps pour arriver où.',
  'playable-build': 'Les builds jouables, annoncés par le bot à chaque déploiement.',
  feedback: 'Vos retours de partie : bugs, ennuis, moments de joie.',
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

/** Announcement posted in `playable-build` on `build.deployed`: link, short hash, notes. */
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
