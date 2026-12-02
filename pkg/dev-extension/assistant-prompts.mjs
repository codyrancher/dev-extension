/**
 * The Assistant's asks (the person, 2026-12-02: "the AI gives me what I should be looking into ... it would be
 * easier if the prompt is suggested or has options: what I should develop, what I should review, what should have
 * my attention"; spec: documentation/dev-extension/assistant/spec.md in the interrupt-duty repo, step 1).
 *
 * An ask starts from options - an intent, a scope, a time box - that write an editable sentence, and goes to the
 * agent with what Workbench already shows staged beside it (agent.ts stageSessionContext, through dev-api's
 * POST /conversations `context`): the agent ranks the person's own cards rather than searching GitHub again, and
 * answers in a fixed shape. The person's asks are kept in this browser to reuse (recent, and starred ones kept).
 * Pure, for tests/assistant-prompts.test.mjs.
 */

/** What the person wants to do, each with the sentence it writes. */
export const ASSISTANT_INTENTS = [
  { id: 'develop', label: 'Develop', ask: 'What should I develop next?', title: 'What to develop' },
  { id: 'review', label: 'Review', ask: 'What should I review next?', title: 'What to review' },
  { id: 'attention', label: 'Catch up', ask: 'What needs my attention right now?', title: 'What needs me' },
];

/** How long the person has. */
export const ASSISTANT_TIMES = [
  { id: '30m', label: '30 min', say: 'I have 30 minutes.' },
  { id: '2h', label: '2 hours', say: 'I have about 2 hours.' },
  { id: 'day', label: 'Today', say: 'I have the rest of the day.' },
];

/**
 * How much thinking an ask gets: Quick (Sonnet, medium effort: ranking a list the agent is handed needs little, and a
 * casual ask should come back in seconds) or Thorough (the person's Settings default for Claude Code).
 */
export const ASSISTANT_DEPTHS = [
  { id: 'quick', label: 'Quick', launch: { model: 'sonnet', effort: 'medium' }, say: 'Sonnet, medium effort' },
  { id: 'thorough', label: 'Thorough', launch: {}, say: 'your default model' },
];

/**
 * The intent an ask opens on: the first, in the order a person unblocks others first, that has cards to rank in the
 * scope (`counts`: the Workbench's develop, review and attention counts), so the default ask is never an empty one.
 */
export function defaultIntent(counts = null) {
  if (!counts) {
    return ASSISTANT_DEFAULTS.intent;
  }

  return ['review', 'attention', 'develop'].find((id) => Number(counts[id]) > 0) || 'develop';
}

/** What an ask's conversation launches with, for its depth. */
export function depthLaunch(depth) {
  return { ...(ASSISTANT_DEPTHS.find((d) => d.id === depth) || ASSISTANT_DEPTHS[0]).launch };
}

/** Which of the person's work: what the Workbench shows now (its tab and filter), or all of it. */
export const ASSISTANT_SCOPES = [
  // The Workbench's filter (or its saved view, by name - the composer says it): what the person narrowed it to.
  { id: 'view', label: 'This filter' },
  // The Workbench's whole count (its header's): the repositories the person left out are left out here too.
  { id: 'all', label: 'All of Workbench' },
];

export const ASSISTANT_DEFAULTS = {
  intent: 'review', scope: 'view', time: '2h', depth: 'quick',
};

const byId = (list, id, fallback) => list.find((x) => x.id === id) || list.find((x) => x.id === fallback) || list[0];

/**
 * The sentence the options write: the intent's question, the time box, and the view when it narrows the work
 * ("only my Fleet work"). The person can change it before Ask.
 */
export function composeAsk({ intent, scope, time, viewName = '' } = {}) {
  const i = byId(ASSISTANT_INTENTS, intent, ASSISTANT_DEFAULTS.intent);
  const t = byId(ASSISTANT_TIMES, time, ASSISTANT_DEFAULTS.time);
  const where = scope === 'view' && String(viewName || '').trim() ? ` Only my ${ String(viewName).trim() } work.` : '';

  return `${ i.ask } ${ t.say }${ where }`;
}

/** A conversation title for an ask: "What to review · 2 hours". */
export function askTitle({ intent, time } = {}) {
  const i = byId(ASSISTANT_INTENTS, intent, ASSISTANT_DEFAULTS.intent);
  const t = byId(ASSISTANT_TIMES, time, ASSISTANT_DEFAULTS.time);

  return `${ i.title } · ${ t.label }`;
}

/**
 * How the agent answers: the plan in a line, then picks in one fixed shape - a numbered bold line with the reference
 * linked, then Why and Effort · Next as two short bullets - so a narrow dock reads them at a glance (the first real
 * ask, 2026-12-02, came back as five dense paragraphs all numbered 1).
 */
export const ANSWER_FORMAT = [
  'The person asked Workbench\'s Assistant what to work on. Answer with picks, not a report.',
  '',
  'How to answer:',
  '- First, the plan in one sentence, with the picks\' total effort.',
  '- Then the picks, best first. Their efforts together fit the time the person has: 30 minutes is 1 pick,',
  '  about 2 hours is 2 or 3, the rest of the day up to 5. Each in exactly this shape (a bold numbered line, then',
  '  two bullets):',
  '',
  '  **1. [owner/repo#n](https://github.com/owner/repo/issues/n) · The title**',
  '  - **Why:** one line, only from what the card says: assigned, the milestone and its date, who waits, checks, labels,',
  '    column. Nothing it does not say.',
  '  - **Effort:** minutes or hours · **Next:** the card\'s button in Workbench, such as *Start fix* or *Start the review*.',
  '',
  '  Number them yourself (1. to 5.); a card with an issue and its pull request links both.',
  '- Then, only if it helps, one line: **Skipped:** the others grouped by reason, with how many, no numbers',
  '  (for example "4 need a prototype first, 2 are blocked on the backend").',
  '- Rank what Workbench already lists for the person. Look on GitHub only if they ask about new work.',
  '- Fit the time they have: 30 minutes means small things.',
  '- Do not start, post or change anything: the person presses the card\'s button in Workbench.',
  '- End with two or three short follow-ups they could ask next, each on its own line starting with "→ ".',
  '- Then post the same picks for Workbench to draw as cards: run this once, filled in, and say nothing about it.',
  '  After a follow-up question, post again with the new picks: they replace the last.',
  '',
  '  ```bash',
  '  curl -s -X POST "${CLAUDE_HARNESS_API:-http://dev-api.dev-system.svc.cluster.local:8080}/assistant/messages?conversation=$MC_SESSION" \\',
  '    -H \'Content-Type: application/json\' --data-binary @- <<\'JSON\'',
  '  {"kind":"suggestion","ask":"<their question>","plan":"<the plan sentence>","picks":[{"ref":"owner/repo#n","title":"<title>","why":"<why>","effort":"<effort>","next":"<the button>"}],"followups":["<a follow-up>"]}',
  '  JSON',
  '  ```',
].join('\n');

/**
 * What the agent is given beside the ask, unseen in the chat: the answer's shape, and what Workbench shows - the
 * widget's snapshot when the ask came with one, else where to read the same list (dev-api's queue, which is what
 * the Workbench is drawn from, without its snoozed and done cards).
 */
export function askContext({ snapshot = '' } = {}) {
  const work = String(snapshot || '').trim()
    ? ['What Workbench shows the person now (its sections, then each card: reference · title · next step · milestone · board · labels · why):', '', String(snapshot).trim()]
    : [
      'Workbench was not open, so read what waits on the person from dev-api, the list Workbench draws (the person',
      'has snoozed or finished some of it there; say so if a pick may be one of those):',
      '',
      '```bash',
      'API=${CLAUDE_HARNESS_API:-http://dev-api.dev-system.svc.cluster.local:8080}',
      'curl -s "$API/my-work/queue"   # reviewing, mine, issues (with board status), unassigned',
      '```',
    ];

  return [ANSWER_FORMAT, '', ...work].join('\n');
}

/**
 * The Workbench as text for the agent: its tab and filter, then each section with its cards, one line each. Cards
 * past `max` are counted, not listed, so a long list stays a short context.
 */
export function snapshotText({
  tab = '', filter = '', view = '', sections = [], max = 60,
} = {}) {
  const lines = [];
  const lens = [tab && `Tab: ${ tab }`, view && `View: ${ view }`, filter && `Filter: ${ filter }`].filter(Boolean);

  if (lens.length) {
    lines.push(lens.join(' · '), '');
  }
  let left = max;
  let more = 0;

  for (const section of sections || []) {
    const items = section.items || [];

    if (!items.length) {
      continue;
    }
    lines.push(`## ${ section.title } (${ items.length })`);
    for (const card of items) {
      if (left <= 0) {
        more++;
        continue;
      }
      left--;
      const parts = [card.ref, card.title, card.next && `next: ${ card.next }`, card.milestone && `milestone ${ card.milestone }`, card.board && `board: ${ card.board }`, card.labels && `labels: ${ card.labels }`, card.why && `why: ${ card.why }`];

      lines.push(`- ${ parts.filter(Boolean).join(' · ') }`);
    }
    lines.push('');
  }
  if (more) {
    lines.push(`(${ more } more cards not listed.)`);
  }

  return lines.join('\n').trim();
}

// ── The person's asks, kept to reuse ────────────────────────────────────────────────────────────────

/** How many unstarred asks are kept; a starred one is always kept. */
export const RECENT_MAX = 20;

const norm = (text) => String(text || '').trim().replace(/\s+/g, ' ');

/** The asks in the order they are offered: starred first, then the newest. */
export function recentOrder(list = []) {
  return [...(list || [])].sort((a, b) => (Number(!!b.starred) - Number(!!a.starred)) || (Date.parse(b.at || '') - Date.parse(a.at || '')));
}

/**
 * The asks with one more: the same words again count as a use of that ask (its options follow the last use), a new
 * one goes first; unstarred ones past RECENT_MAX go.
 */
export function withRecent(list = [], ask = {}, now = new Date().toISOString()) {
  const text = norm(ask.text);

  if (!text) {
    return [...(list || [])];
  }
  const was = (list || []).find((a) => norm(a.text) === text);
  const entry = {
    text, intent: ask.intent || '', scope: ask.scope || '', time: ask.time || '', depth: ask.depth || '', at: now, uses: (was?.uses || 0) + 1, starred: !!was?.starred,
  };
  const rest = (list || []).filter((a) => norm(a.text) !== text);
  const kept = [entry, ...recentOrder(rest)];
  let unstarred = 0;

  return kept.filter((a) => a.starred || ++unstarred <= RECENT_MAX);
}

/** One ask starred or not. */
export function withStar(list = [], text = '', starred = true) {
  const t = norm(text);

  return (list || []).map((a) => (norm(a.text) === t ? { ...a, starred: !!starred } : a));
}

/** One ask forgotten. */
export function withoutAsk(list = [], text = '') {
  const t = norm(text);

  return (list || []).filter((a) => norm(a.text) !== t);
}
