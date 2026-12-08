import { describe, expect, it, vi } from 'vitest';
import {
  buildUserPrompt,
  createDeepSeekGenerator,
  DEEPSEEK_CHAT_URL,
  type JobTitleRequest,
  MAX_JOB_TITLE_LENGTH,
  parseSuggestion,
} from './deepseek.js';

const REQUEST: JobTitleRequest = {
  slop: {
    title: 'Éteindre le soleil',
    premise: 'éteindre le soleil en commençant par cracher dessus',
  },
  name: 'Dam',
  kind: 'human',
  messages: ['Add the spit cannon', 'Tune the evaporation rate'],
};

function completion(content: string | null, finishReason = 'stop') {
  return new Response(
    JSON.stringify({
      id: 'x',
      object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finishReason }],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('createDeepSeekGenerator', () => {
  it('calls chat completions in JSON mode, without thinking, and parses the answer', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      completion('{"job_title": "Lead Spit Physicist", "blurb": "A craché juste."}'),
    );
    const generator = createDeepSeekGenerator({
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      fetch: fetchMock,
    });

    await expect(generator.generate(REQUEST)).resolves.toEqual({
      job_title: 'Lead Spit Physicist',
      blurb: 'A craché juste.',
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(DEEPSEEK_CHAT_URL);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      model: 'deepseek-flash',
      response_format: { type: 'json_object' },
      thinking: { type: 'disabled' },
      stream: false,
    });
    // JSON mode requires the word "json" in the prompt.
    expect(body.messages[0].content).toMatch(/json/i);
    expect(body.messages[1].content).toContain('cracher dessus');
    expect(body.messages[1].content).toContain('- Add the spit cannon');
  });

  it.each([
    [
      'an HTTP error',
      () => new Response('{"error":{"message":"Insufficient Balance"}}', { status: 402 }),
      /402.*Insufficient/,
    ],
    ['a blank answer (JSON mode failure)', () => completion('   '), /empty/],
    ['a null answer', () => completion(null), /empty/],
    ['a truncated answer', () => completion('{"job_title": "Lead', 'length'), /truncated/],
    ['an answer that is not JSON', () => completion('Lead Spit Physicist'), /invalid JSON/],
    ['an answer without a job title', () => completion('{"title": "x"}'), /job_title/],
    ['an unexpected response shape', () => new Response('{"choices": []}'), /shape/],
  ])('rejects on %s', async (_label, respond, error) => {
    const generator = createDeepSeekGenerator({
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      fetch: async () => respond(),
    });
    await expect(generator.generate(REQUEST)).rejects.toThrow(error);
  });

  it('rejects when the network fails', async () => {
    const generator = createDeepSeekGenerator({
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(generator.generate(REQUEST)).rejects.toThrow('fetch failed');
  });
});

describe('parseSuggestion', () => {
  it('trims, flattens and bounds the texts; the blurb is optional', () => {
    const suggestion = parseSuggestion(
      JSON.stringify({ job_title: `  Chef\n${'x'.repeat(200)}  ` }),
    );
    expect(suggestion.job_title.startsWith('Chef x')).toBe(true);
    expect(suggestion.job_title).toHaveLength(MAX_JOB_TITLE_LENGTH);
    expect(suggestion.blurb).toBe('');
  });
});

describe('buildUserPrompt', () => {
  it('keeps the most recent messages only', () => {
    const messages = Array.from({ length: 10 }, (_, i) => `commit ${i}`);
    const prompt = buildUserPrompt({ ...REQUEST, kind: 'agent', messages }, 3);
    expect(prompt).toContain('agent IA');
    expect(prompt).toContain('Commits (10, les 3 plus récents)');
    expect(prompt).not.toContain('commit 6');
    expect(prompt).toContain('- commit 9');
  });
});

// Real API call, only when a key is available: `DEEPSEEK_API_KEY=… npx vitest run src/credits`.
const apiKey = process.env.DEEPSEEK_API_KEY;
describe.skipIf(!apiKey)('DeepSeek (live)', () => {
  it('invents a job title', { timeout: 60_000 }, async () => {
    const generator = createDeepSeekGenerator({
      apiKey: apiKey as string,
      model: process.env.DEEPSEEK_MODEL || 'deepseek-flash',
    });
    const suggestion = await generator.generate(REQUEST);
    expect(suggestion.job_title.length).toBeGreaterThan(0);
    expect(typeof suggestion.blurb).toBe('string');
  });
});
