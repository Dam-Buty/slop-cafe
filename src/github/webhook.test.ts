import { beforeEach, describe, expect, it } from 'vitest';
import type { BusEvents } from '../contracts/bus.js';
import { createTestApp, createTestConfig } from '../testing/index.js';
import { repoKey, signWebhook, verifyWebhookSignature, WEBHOOK_PATH } from './webhook.js';

const SECRET = 'whsec-0123456789abcdef';

type Emitted =
  | { name: 'issue.opened'; payload: BusEvents['issue.opened'] }
  | { name: 'pull_request.merged'; payload: BusEvents['pull_request.merged'] };

let app: ReturnType<typeof createTestApp>['app'];
let services: ReturnType<typeof createTestApp>['services'];
let emitted: Emitted[];

async function setup(secret: string | null = SECRET) {
  const config = createTestConfig();
  config.github = { ...config.github, webhookSecret: secret };
  ({ app, services } = createTestApp({ config }));
  emitted = [];
  services.bus.on('issue.opened', (payload) => {
    emitted.push({ name: 'issue.opened', payload });
  });
  services.bus.on('pull_request.merged', (payload) => {
    emitted.push({ name: 'pull_request.merged', payload });
  });
  await services.community.createSlop({
    slug: 'put-out-the-sun',
    title: 'Éteindre le soleil',
    premise: 'Cracher dessus',
    status: 'active',
    repo_url: 'https://github.com/Slop-Cafe/put-out-the-sun',
  });
}

beforeEach(() => setup());

const repository = (fullName = 'Slop-Cafe/put-out-the-sun') => ({
  id: 1,
  name: fullName.split('/')[1],
  full_name: fullName,
  html_url: `https://github.com/${fullName}`,
});

const issueOpened = (fullName?: string) => ({
  action: 'opened',
  issue: {
    number: 12,
    title: 'Le soleil se rallume tout seul',
    html_url: 'https://github.com/Slop-Cafe/put-out-the-sun/issues/12',
    user: { login: 'octocat' },
  },
  repository: repository(fullName),
  sender: { login: 'octocat' },
});

const pullRequestClosed = (merged: boolean) => ({
  action: 'closed',
  number: 34,
  pull_request: {
    number: 34,
    title: 'Ajoute un seau plus grand',
    html_url: 'https://github.com/Slop-Cafe/put-out-the-sun/pull/34',
    user: { login: 'hubot' },
    merged,
  },
  repository: repository(),
  sender: { login: 'octocat' },
});

async function deliver(
  event: string,
  payload: unknown,
  options: { signature?: string | null; contentType?: string; body?: string } = {},
) {
  const body = options.body ?? JSON.stringify(payload);
  const headers: Record<string, string> = {
    'content-type': options.contentType ?? 'application/json',
    'x-github-event': event,
    'x-github-delivery': '72d3162e-cc78-11e3-81ab-4c9367dc0958',
    'user-agent': 'GitHub-Hookshot/044aadd',
  };
  const signature = options.signature === undefined ? signWebhook(SECRET, body) : options.signature;
  if (signature !== null) headers['x-hub-signature-256'] = signature;
  const res = await app.request(WEBHOOK_PATH, { method: 'POST', body, headers });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return res;
}

describe('POST /api/github/webhook', () => {
  it('announces an opened issue', async () => {
    const res = await deliver('issues', issueOpened());
    expect(res.status).toBe(202);
    expect(emitted).toEqual([
      {
        name: 'issue.opened',
        payload: {
          slop: expect.objectContaining({ slug: 'put-out-the-sun' }),
          issue: {
            number: 12,
            title: 'Le soleil se rallume tout seul',
            url: 'https://github.com/Slop-Cafe/put-out-the-sun/issues/12',
            author: 'octocat',
          },
        },
      },
    ]);
  });

  it('announces a merged pull request, not one closed without merge', async () => {
    expect((await deliver('pull_request', pullRequestClosed(false))).status).toBe(204);
    expect(emitted).toEqual([]);
    expect((await deliver('pull_request', pullRequestClosed(true))).status).toBe(202);
    expect(emitted).toEqual([
      {
        name: 'pull_request.merged',
        payload: {
          slop: expect.objectContaining({ slug: 'put-out-the-sun' }),
          pull_request: {
            number: 34,
            title: 'Ajoute un seau plus grand',
            url: 'https://github.com/Slop-Cafe/put-out-the-sun/pull/34',
            author: 'hubot',
          },
        },
      },
    ]);
  });

  it('ignores other events and actions', async () => {
    expect((await deliver('ping', { zen: 'Keep it logically awesome.' })).status).toBe(204);
    expect((await deliver('issues', { ...issueOpened(), action: 'edited' })).status).toBe(204);
    expect(
      (await deliver('pull_request', { ...pullRequestClosed(false), action: 'opened' })).status,
    ).toBe(204);
    expect((await deliver('push', { repository: repository() })).status).toBe(204);
    expect(emitted).toEqual([]);
  });

  it('ignores unknown repositories and archived slops', async () => {
    expect((await deliver('issues', issueOpened('Slop-Cafe/slop-template'))).status).toBe(204);
    expect((await deliver('issues', issueOpened('Someone/put-out-the-sun'))).status).toBe(204);
    await services.community.updateSlop('put-out-the-sun', { status: 'archived' });
    expect((await deliver('issues', issueOpened())).status).toBe(204);
    expect(emitted).toEqual([]);
  });

  it('matches the repo whatever its case or a .git suffix', async () => {
    await services.community.updateSlop('put-out-the-sun', {
      repo_url: 'https://github.com/slop-cafe/Put-Out-The-Sun.git',
    });
    expect((await deliver('issues', issueOpened())).status).toBe(202);
  });

  it('rejects a missing or wrong signature with 401, and announces nothing', async () => {
    const body = JSON.stringify(issueOpened());
    expect((await deliver('issues', null, { body, signature: null })).status).toBe(401);
    expect(
      (await deliver('issues', null, { body, signature: signWebhook('wrong-secret', body) }))
        .status,
    ).toBe(401);
    // Signed, then tampered with.
    const signature = signWebhook(SECRET, body);
    const tampered = body.replace('octocat', 'mallory');
    expect((await deliver('issues', null, { body: tampered, signature })).status).toBe(401);
    expect(emitted).toEqual([]);
  });

  it('answers 503 and announces nothing without GITHUB_WEBHOOK_SECRET', async () => {
    await setup(null);
    const res = await deliver('issues', issueOpened());
    expect(res.status).toBe(503);
    expect(emitted).toEqual([]);
  });

  it('accepts the form-encoded content type too', async () => {
    const body = new URLSearchParams({ payload: JSON.stringify(issueOpened()) }).toString();
    const res = await deliver('issues', null, {
      body,
      contentType: 'application/x-www-form-urlencoded',
    });
    expect(res.status).toBe(202);
    expect(emitted).toHaveLength(1);
  });

  it('rejects a signed body that is not a JSON object', async () => {
    expect((await deliver('issues', null, { body: 'not json' })).status).toBe(400);
    expect((await deliver('issues', null, { body: '[1]' })).status).toBe(400);
  });
});

describe('helpers', () => {
  it('signs like GitHub (HMAC-SHA256 hex, sha256= prefix)', () => {
    // Example of https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
    expect(signWebhook("It's a Secret to Everybody", 'Hello, World!')).toBe(
      'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17',
    );
    const body = new TextEncoder().encode('{}');
    expect(verifyWebhookSignature(SECRET, body, signWebhook(SECRET, body))).toBe(true);
    expect(verifyWebhookSignature(SECRET, body, 'sha256=00')).toBe(false);
    expect(verifyWebhookSignature(SECRET, body, undefined)).toBe(false);
  });

  it('normalizes repository URLs and full names', () => {
    expect(repoKey('https://github.com/Slop-Cafe/Put-Out-The-Sun.git/')).toBe(
      'slop-cafe/put-out-the-sun',
    );
    expect(repoKey('Slop-Cafe/put-out-the-sun')).toBe('slop-cafe/put-out-the-sun');
    expect(repoKey('https://gitlab.com/a/b')).toBeNull();
  });
});
