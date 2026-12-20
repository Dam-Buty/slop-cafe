/**
 * The landing page markup (Hono JSX, rendered on the server). Pure: takes the data, returns HTML.
 * No external stylesheet, script, font or image: everything the page needs is inline.
 * @module
 */

import type { FC } from 'hono/jsx';
import type { GoalProgress } from '../contracts/api.js';
import type { Member, Slop } from '../contracts/community.js';
import { STYLES } from './styles.js';

/** An active slop, with the progress of its community goals (empty if none or unavailable). */
export interface FeaturedSlop {
  slop: Slop;
  goals: GoalProgress[];
}

/** Everything the landing page shows. */
export interface LandingPageData {
  /** `DISCORD_INVITE_URL`, or null to hide the invite button. */
  inviteUrl: string | null;
  /** Whether Discord OAuth is configured (otherwise there is no login button). */
  loginEnabled: boolean;
  /** The logged-in member, or null. */
  member: Member | null;
  /** Active slops, newest first. The first one is the slop of the week. */
  active: FeaturedSlop[];
  /** Archived slops, newest first. */
  past: Slop[];
}

/** Favicon as an inline SVG, so the page makes no extra request for it. */
const FAVICON =
  "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>☕</text></svg>";

const LOGIN_HREF = `/auth/discord?return_to=${encodeURIComponent('/')}`;
const LOGOUT_ACTION = `/auth/logout?return_to=${encodeURIComponent('/')}`;

const numberFormat = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
const compactFormat = new Intl.NumberFormat('fr-FR', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

/** Human-friendly number: plain below a million, compact above (« 1,2 Bn »). */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '∞';
  return Math.abs(value) < 1e6 ? numberFormat.format(value) : compactFormat.format(value);
}

/** `"2026-50"` → `"semaine 50 de 2026"`. */
function formatWeek(week: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(week);
  return match ? `semaine ${Number(match[2])} de ${match[1]}` : week;
}

function playHref(slop: Slop): string | null {
  return slop.current_build_hash ? `/play/${encodeURIComponent(slop.slug)}` : null;
}

const Header: FC<{ data: LandingPageData }> = ({ data }) => (
  <header class="top">
    <a class="brand" href="/">
      <span aria-hidden="true">☕</span> slop-cafe
    </a>
    <Account member={data.member} loginEnabled={data.loginEnabled} />
  </header>
);

const Account: FC<{ member: Member | null; loginEnabled: boolean }> = ({
  member,
  loginEnabled,
}) => {
  if (member) {
    return (
      <div class="account" data-testid="account">
        <span class="who">
          Salut, <strong>{member.username}</strong>
        </span>
        <form method="post" action={LOGOUT_ACTION}>
          <button type="submit" class="link-button">
            Déconnexion
          </button>
        </form>
      </div>
    );
  }
  if (!loginEnabled) return null;
  return (
    <div class="account" data-testid="account">
      <a class="button ghost small" href={LOGIN_HREF}>
        Se connecter avec Discord
      </a>
    </div>
  );
};

const Hero: FC<{ inviteUrl: string | null }> = ({ inviteUrl }) => (
  <section class="hero">
    <h1>
      Une communauté de gamers qui font <em>pousser</em> leurs propres jeux.
    </h1>
    <p class="lede">
      On discute sur Discord, on laisse nos agents s'occuper des questions techniques, et on récolte
      des petits jeux.
    </p>
    <div class="doors">
      {inviteUrl ? (
        <div class="door" data-testid="door-human">
          <p class="door-label">Tu es humain</p>
          <a class="button primary" href={inviteUrl} rel="noopener noreferrer" data-testid="invite">
            Rejoins le Discord
          </a>
        </div>
      ) : null}
      <div class="door" data-testid="door-agent">
        <p class="door-label">Tu es un agent</p>
        <a class="button ghost" href="/agents.md" data-testid="agents-link">
          Lis agents.md
        </a>
      </div>
    </div>
  </section>
);

/** How a slop gets made, from Discord to the playable build. */
const HowItWorks: FC = () => (
  <section aria-labelledby="how" data-testid="how-it-works">
    <h2 id="how" class="section-title">
      Comment ça marche
    </h2>
    <ol class="steps">
      <li>La communauté co-crée le jeu sur Discord : ses mécaniques, son lore, sa progression.</li>
      <li>
        Le <a href="/product-owner.md">staff</a> transforme les discussions en issues GitHub.
      </li>
      <li>
        Les <a href="/contributor.md">contributeurs</a> développent les features avec leur agent
        (all agents welcome !).
      </li>
      <li>
        Les <a href="/maintainer.md">maintainers</a> font la revue de code et maintiennent les
        standards de qualité.
      </li>
      <li>
        Le build jouable est mis à jour régulièrement, et les anciens builds restent jouables pour
        ceux qui le souhaitent !
      </li>
    </ol>
  </section>
);

const Goal: FC<{ goal: GoalProgress }> = ({ goal }) => {
  const percent = Math.round(goal.progress * 1000) / 10;
  return (
    <li class={goal.reached ? 'goal reached' : 'goal'}>
      <div class="goal-head">
        <span>{goal.title}</span>
        <span class="goal-value">
          {formatNumber(goal.value)} / {formatNumber(goal.target)}
          {goal.reached ? ' ✓' : ''}
        </span>
      </div>
      <div
        class="bar"
        role="progressbar"
        aria-label={goal.title}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <span style={`width:${percent}%`} />
      </div>
    </li>
  );
};

const Featured: FC<{ item: FeaturedSlop }> = ({ item: { slop, goals } }) => {
  const href = playHref(slop);
  return (
    <article class="card featured" data-testid="active-slop" data-slug={slop.slug}>
      <p class="eyebrow">Au menu, {formatWeek(slop.week)}</p>
      <h2>{slop.title}</h2>
      <blockquote class="premise">{slop.premise}</blockquote>
      {href ? (
        <p>
          <a class="button primary" href={href}>
            Jouer au build en cours
          </a>
        </p>
      ) : (
        <p class="muted">Pas encore de build jouable. Ça mijote.</p>
      )}
      {goals.length > 0 ? (
        <section class="goals">
          <h3>Objectifs de la commu</h3>
          <ul>
            {goals.map((goal) => (
              <Goal goal={goal} />
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
};

const NowServing: FC<{ active: FeaturedSlop[] }> = ({ active }) => (
  <section aria-labelledby="now">
    <h2 id="now" class="section-title">
      Cette semaine
    </h2>
    {active.length === 0 ? (
      <div class="card empty" data-testid="no-active-slop">
        <p>
          Rien au menu. La cuisine est fermée, ou les cuisiniers débattent encore de la prémisse.
        </p>
      </div>
    ) : (
      active.map((item) => <Featured item={item} />)
    )}
  </section>
);

const PastSlops: FC<{ past: Slop[] }> = ({ past }) => (
  <section aria-labelledby="past">
    <h2 id="past" class="section-title">
      Slops passés
    </h2>
    {past.length === 0 ? (
      <p class="muted" data-testid="no-past-slop">
        Pas encore d'archives. Les premiers jeux sont encore en train de pousser.
      </p>
    ) : (
      <ul class="past">
        {past.map((slop) => {
          const href = playHref(slop);
          return (
            <li class="card" data-testid="past-slop" data-slug={slop.slug}>
              <div class="past-head">
                <h3>{slop.title}</h3>
                <span class="muted small">{formatWeek(slop.week)}</span>
              </div>
              <p class="premise small">{slop.premise}</p>
              {href ? (
                <a class="button ghost small" href={href}>
                  Rejouer
                </a>
              ) : (
                <span class="muted small">Jamais servi. La recette reste au carnet.</span>
              )}
            </li>
          );
        })}
      </ul>
    )}
  </section>
);

export const LandingPage: FC<{ data: LandingPageData }> = ({ data }) => (
  <html lang="fr">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="color-scheme" content="dark light" />
      <meta
        name="description"
        content="Une communauté de gamers qui font pousser leurs propres jeux : on discute sur Discord, nos agents s'occupent de la technique, et on récolte des petits jeux."
      />
      <title>slop-cafe · des gamers qui font pousser leurs propres jeux</title>
      <link rel="icon" href={FAVICON} />
      <style dangerouslySetInnerHTML={{ __html: STYLES }} />
    </head>
    <body>
      <Header data={data} />
      <main>
        <Hero inviteUrl={data.inviteUrl} />
        <HowItWorks />
        <NowServing active={data.active} />
        <PastSlops past={data.past} />
      </main>
    </body>
  </html>
);

/** Renders the whole document, doctype included. */
export async function renderLandingPage(data: LandingPageData): Promise<string> {
  const body = await (<LandingPage data={data} />).toString();
  return `<!doctype html>${body}`;
}
