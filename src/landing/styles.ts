/**
 * Inline stylesheet of the landing page. Mobile first, dark by default, light if the visitor asks
 * for it. System fonts only: the page loads nothing from anywhere.
 * @module
 */

export const STYLES = `
:root {
  color-scheme: dark;
  --bg: #121014;
  --surface: #1d1a20;
  --border: #322c37;
  --text: #ece6ef;
  --muted: #a69cab;
  --accent: #f5b041;
  --accent-text: #1a1206;
  --discord: #5865f2;
  --ok: #58d68d;
  --radius: 14px;
}
@media (prefers-color-scheme: light) {
  :root {
    color-scheme: light;
    --bg: #faf6f0;
    --surface: #ffffff;
    --border: #e6ddd2;
    --text: #221c26;
    --muted: #6d6472;
    --accent: #c77c02;
    --accent-text: #ffffff;
    --ok: #1e8449;
  }
}
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
a { color: var(--accent); }
h1, h2, h3 { line-height: 1.2; margin: 0 0 .5rem; }
p { margin: 0 0 1rem; }
.top, main { width: 100%; max-width: 44rem; margin: 0 auto; padding: 0 1rem; }
.top {
  display: flex; flex-wrap: wrap; gap: .5rem 1rem;
  align-items: center; justify-content: space-between;
  padding-top: 1rem; padding-bottom: 1rem;
}
.brand { font-weight: 700; text-decoration: none; color: var(--text); font-size: 1.1rem; }
.account { display: flex; align-items: center; gap: .75rem; font-size: .9rem; }
.account form { margin: 0; }
.who { color: var(--muted); }
.who strong { color: var(--text); }
.hero { padding: 1.5rem 0 1rem; }
.hero h1 { font-size: clamp(1.75rem, 7vw, 2.6rem); }
.hero em { color: var(--accent); font-style: normal; }
.lede { font-size: 1.1rem; }
.doors { display: grid; gap: .75rem; margin-top: 1.5rem; }
.door {
  display: flex; flex-direction: column; gap: .4rem;
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 1rem;
}
.door-label { margin: 0; color: var(--muted); font-size: .85rem; font-weight: 600; }
.door .button { width: 100%; }
.button {
  display: inline-block; border-radius: 999px; padding: .75rem 1.25rem;
  font-weight: 600; text-decoration: none; border: 1px solid transparent;
  min-height: 44px; text-align: center;
}
.button.primary { background: var(--accent); color: var(--accent-text); }
.button.ghost { border-color: var(--border); color: var(--text); }
.button.small { padding: .45rem .9rem; font-size: .9rem; min-height: 36px; }
.hero .button.primary { background: var(--discord); color: #fff; }
.link-button {
  background: none; border: 0; padding: 0; color: var(--muted);
  font: inherit; text-decoration: underline; cursor: pointer;
}
.section-title {
  font-size: .85rem; text-transform: uppercase; letter-spacing: .08em;
  color: var(--muted); margin: 2rem 0 .75rem;
}
.steps {
  margin: 0; padding: 1rem 1rem 1rem 2.25rem;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
}
.steps li { margin-bottom: .5rem; }
.steps li:last-child { margin-bottom: 0; }
.steps li::marker { color: var(--accent); font-weight: 700; }
.card {
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 1.25rem; margin-bottom: 1rem;
}
.card.featured { border-color: var(--accent); }
.card.empty p, .card p:last-child { margin-bottom: 0; }
.eyebrow { color: var(--accent); font-size: .85rem; font-weight: 600; margin-bottom: .25rem; }
.featured h2 { font-size: 1.6rem; }
.premise {
  margin: 0 0 1rem; padding-left: .9rem; border-left: 3px solid var(--border);
  font-style: italic;
}
.featured .button.primary { width: 100%; }
.goals h3 { font-size: 1rem; margin-top: 1.25rem; }
.goals ul, .past { list-style: none; padding: 0; margin: 0; }
.goal { margin-bottom: .9rem; }
.goal-head { display: flex; justify-content: space-between; gap: 1rem; font-size: .95rem; }
.goal-value { color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.bar { height: .6rem; border-radius: 999px; background: var(--border); overflow: hidden; margin-top: .3rem; }
.bar span { display: block; height: 100%; background: var(--accent); }
.goal.reached .bar span { background: var(--ok); }
.goal.reached .goal-value { color: var(--ok); }
.past-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: .25rem 1rem; }
.past h3 { font-size: 1.15rem; }
.muted { color: var(--muted); }
.small { font-size: .9rem; }
main { padding-bottom: 2rem; }
a:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (min-width: 40rem) {
  .featured .button.primary { width: auto; }
  .doors { grid-template-columns: 1fr 1fr; }
  .hero { padding-top: 3rem; }
}
`;
