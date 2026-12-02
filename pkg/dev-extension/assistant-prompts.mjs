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
  { id: 'attention', label: 'Needs my attention', ask: 'What needs my attention right now?', title: 'What needs me' },
];

/** How long the person has. */
export const ASSISTANT_TIMES = [
  { id: '30m', label: '30 min', say: 'I have 30 minutes.' },
  { id: '2h', label: '2 hours', say: 'I have about 2 hours.' },
  { id: 'day', label: 'Today', say: 'I have the rest of the day.' },
];

/** Which of the person's work: what the Workbench shows now (its tab and filter), or all of it. */
export const ASSISTANT_SCOPES = [
  { id: 'view', label: 'This view' },
  { id: 'all', label: 'All my work' },
];

export const ASSISTANT_DEFAULTS = { intent: 'review', scope: 'view', time: '2h' };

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

/** How the agent answers: picks drawn as a short list, each with its evidence and the card's own button. */
export const ANSWER_FORMAT = [
  'The person asked Workbench\'s Assistant what to work on. Answer with picks, not a report.',
  '',
  'How to answer:',
  '- At most 5 picks, best first. For each: the reference (owner/repo#n) and its title in bold; one line on why,',
  '  with the evidence (assigned, the milestone and its date, who is waiting, checks, size); the effort (minutes or',
  '  hours); and the next step, named as the card\'s button in Workbench (for example "Start the review", "Start fix").',
  '- Rank what Workbench already lists for the person. Look on GitHub only if they ask about new work.',
  '- Fit the time they have: 30 minutes means small things.',
  '- Do not start, post or change anything: the person presses the card\'s button in Workbench.',
  '- End with two or three short follow-ups they could ask next, each on its own line starting with "→ ".',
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
    text, intent: ask.intent || '', scope: ask.scope || '', time: ask.time || '', at: now, uses: (was?.uses || 0) + 1, starred: !!was?.starred,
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
