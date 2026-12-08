/**
 * Job titles invented by DeepSeek (OpenAI-compatible chat completions, JSON output mode).
 *
 * API reference: https://api-docs.deepseek.com/api/create-chat-completion and
 * https://api-docs.deepseek.com/guides/json_mode. Thinking is disabled: a job title does not need
 * reasoning, and non-thinking mode is faster and cheaper.
 * @module
 */

import { z } from 'zod';
import type { ContributorKind, JobTitleSuggestion } from '../contracts/credits.js';

export const DEEPSEEK_CHAT_URL = 'https://api.deepseek.com/chat/completions';

/** Bounds of the generated texts (the model is asked for less; longer output is cut). */
export const MAX_JOB_TITLE_LENGTH = 80;
export const MAX_BLURB_LENGTH = 240;

/** What the LLM is told about one contributor. Never contains an e-mail address. */
export interface JobTitleRequest {
  /** The slop's title and premise. */
  slop: { title: string; premise: string };
  name: string;
  kind: ContributorKind;
  /** Cleaned commit messages (see `cleanCommitMessage`), oldest first. */
  messages: string[];
}

/** Invents a job title for a contributor. Rejects on any failure; callers fall back. */
export interface JobTitleGenerator {
  generate(request: JobTitleRequest): Promise<JobTitleSuggestion>;
}

export interface DeepSeekOptions {
  apiKey: string;
  /** `DEEPSEEK_MODEL`, e.g. `deepseek-flash`. */
  model: string;
  /** Overridable for tests. */
  url?: string;
  fetch?: typeof fetch;
  /** Per-request timeout. Default 30 s. */
  timeoutMs?: number;
  /** Most recent commit messages sent per contributor. Default 60. */
  maxMessages?: number;
}

const SYSTEM_PROMPT = `Tu écris le générique de fin d'un petit jeu vidéo incrémental, fabriqué en une semaine par une communauté Discord et des agents IA.
On te donne la prémisse du jeu, un intervenant (humain ou agent IA) et la liste de ses messages de commit.
Invente-lui un titre de poste drôle et absurde dans l'esprit du jeu, inspiré de ce qu'il a réellement fait, et une phrase qui résume sa contribution.

Règles :
- "job_title" : 2 à 6 mots, en français ou en anglais de générique de jeu vidéo (par exemple "Lead Spit Physicist" ou "Directeur artistique des flammes").
- "blurb" : une seule phrase en français, 20 mots au plus, au passé composé.
- Pas de nom de personne ni d'adresse e-mail dans le titre ou la phrase.
- Réponds uniquement avec un objet JSON, sans texte autour.

EXEMPLE DE SORTIE JSON :
{"job_title": "Lead Spit Physicist", "blurb": "A prouvé qu'on peut éteindre une étoile avec de la salive."}`;

/** Builds the user message for one contributor. */
export function buildUserPrompt(request: JobTitleRequest, maxMessages = 60): string {
  const messages = request.messages.slice(-maxMessages);
  const omitted = request.messages.length - messages.length;
  return [
    `Jeu : ${request.slop.title}`,
    `Prémisse : ${request.slop.premise}`,
    `Intervenant : ${request.name} (${request.kind === 'agent' ? 'agent IA' : 'humain'})`,
    `Commits (${request.messages.length}${omitted > 0 ? `, les ${messages.length} plus récents` : ''}) :`,
    ...messages.map((message) => `- ${message}`),
  ].join('\n');
}

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable() }),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .min(1),
});

const suggestionSchema = z.object({
  job_title: z.string().trim().min(1),
  blurb: z.string().trim().optional().default(''),
});

/** Parses the model's JSON content into a bounded {@link JobTitleSuggestion}. Throws if unusable. */
export function parseSuggestion(content: string): JobTitleSuggestion {
  // JSON mode replaces non-JSON output with spaces: blank content means the model failed.
  if (!content.trim()) throw new Error('DeepSeek returned an empty answer');
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    throw new Error('DeepSeek returned invalid JSON');
  }
  const result = suggestionSchema.safeParse(raw);
  if (!result.success) throw new Error('DeepSeek answer has no job_title');
  return {
    job_title: truncate(oneLine(result.data.job_title), MAX_JOB_TITLE_LENGTH),
    blurb: truncate(oneLine(result.data.blurb), MAX_BLURB_LENGTH),
  };
}

/** The DeepSeek implementation of {@link JobTitleGenerator}. */
export function createDeepSeekGenerator(options: DeepSeekOptions): JobTitleGenerator {
  const doFetch = options.fetch ?? fetch;
  const url = options.url ?? DEEPSEEK_CHAT_URL;
  const timeoutMs = options.timeoutMs ?? 30_000;

  return {
    async generate(request) {
      const response = await doFetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: options.model,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: buildUserPrompt(request, options.maxMessages) },
          ],
          response_format: { type: 'json_object' },
          thinking: { type: 'disabled' },
          temperature: 1.3,
          max_tokens: 300,
          stream: false,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        // The body may explain the error (bad key, insufficient balance…), never the key itself.
        const detail = (await response.text().catch(() => '')).slice(0, 300);
        throw new Error(`DeepSeek responded ${response.status}: ${detail}`);
      }
      const completion = completionSchema.safeParse(await response.json());
      if (!completion.success) throw new Error('Unexpected DeepSeek response shape');
      const choice = completion.data.choices[0] as z.infer<typeof completionSchema>['choices'][0];
      if (choice.finish_reason === 'length') throw new Error('DeepSeek answer was truncated');
      return parseSuggestion(choice.message.content ?? '');
    },
  };
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}
