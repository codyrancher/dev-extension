// Finish the update (multi-user phase 2, design B1 and B2, design review rounds 2 to 4): every sentence the Finish
// sheet, the setup gate's `finish` card, the ready card's setup line, the agent panel's waiting line, the bell and the
// FYI item say, and the rules that choose between them. One module from state to words, so a node test reads every
// sentence a person can be shown and holds it free of internal words, as release-updates.mjs does for versions.
//
// Two forms of the same steps (design review R3-B1): `needed`, an update over work that is already here, and `setup`,
// a fresh install with nothing to adopt, which never says "update" about itself and offers no Undo. A third since
// multi-user phase 3 (its design review 6.4): `agent`, when every step left is phase 3's, which gives the agent
// Workbench set up sign-ins of its own; phase 2's words would ask the person to confirm what phase 2 already did.
//
// The facts are dev-api's: GET /system/migrations (each entry's `applied`, `label`, `count`, `running`, `state`),
// each plan's report (person-adopt's `items`, `candidates` and `hint`), GET /system/counts before and after, and
// GET /me (`finish`, `legacy`, `finishedBy`; me-record.mjs reads its form). finish-update.ts reads them and drives the presses; the sheet is
// components/version/FinishUpdateSheet.vue. Plain JavaScript with no imports; every top-level name starts with
// `finishUpdate` or `FINISH_UPDATE_`.

/**
 * Whether this release can put the steps back. R1 can; R2 reads only the new places, so it has no Undo, and its Failed
 * state offers Go back in its place (pm round 2 S6; the designer's R2 captures review, R2-F2). Phase 5 R2 (P5.12)
 * keeps Undo closed now that `project-adopt` is applied and pre-Finish fallbacks are gone.
 */
export const FINISH_UPDATE_UNDO = false;

/** The kinds the sheet's tiles show, in order, with their words for one and for many. */
export const FINISH_UPDATE_TILES = [
  ['workspaces', 'workspace', 'workspaces'],
  ['conversations', 'conversation', 'conversations'],
  ['notes', 'note', 'notes'],
  ['automations', 'automation', 'automations'],
  ['connections', 'connection', 'connections'],
];

/** The tiles person-adopt counts for the person adopted (migrate-p2-person.mjs, `adopts`). */
const FINISH_UPDATE_TILE_ADOPTED = ['workspaces', 'conversations', 'notes', 'automations'];

/** A step's `count` kind that is a tile's by another name: the owners step counts workspaces by their object. */
const FINISH_UPDATE_TILE_SAME = { appinstances: 'workspaces' };

/** `/system/counts` kinds, in the words "214 notes before, 213 now." uses for each. */
const FINISH_UPDATE_COUNT_WORDS = {
  workspaces:          ['workspace', 'workspaces'],
  conversationFolders: ['conversation folder', 'conversation folders'],
  conversationRows:    ['conversation', 'conversations'],
  notes:               ['note', 'notes'],
  labels:              ['label', 'labels'],
  lineLabels:          ['labeled line', 'labeled lines'],
  automations:         ['automation', 'automations'],
  automationRuns:      ['automation run', 'automation runs'],
  assistantMessages:   ['Assistant message', 'Assistant messages'],
  reviewDocuments:     ['review', 'reviews'],
  secretStores:        ['saved connection', 'saved connections'],
  preferences:         ['saved preference', 'saved preferences'],
  // Multi-user phase 3's two (its plan 2.10, design review 6.4).
  agentLogin:          ['Claude Code sign-in', 'Claude Code sign-ins'],
  agentCredential:     ['agent\'s Rancher token', 'agents\' Rancher tokens'],
  // Multi-user phase 4's two (its design review §2.2).
  githubSigninAsks:    ['GitHub sign-in request', 'GitHub sign-in requests'],
  browserContexts:     ['browser session', 'browser sessions'],
  // Multi-user phase 5's count key (its design review §2.2).
  projectedWorkspaces: ['workspace in a project', 'workspaces in a project'],
};

/** Registry label for phase 4's browser-adopt migration (failure note only, design review §2.2). */
export const FINISH_UPDATE_BROWSER_LABEL = 'Keep the GitHub browser session with its person';

/** Registry label for phase 5's project-adopt migration (failure note only, phase 5 design review §2.2). */
export const FINISH_UPDATE_PROJECT_LABEL = 'Move existing workspaces into their person\'s Rancher project';

/** The states each form's sheet can be in, for `?finish-preview=<state>` and `setup-<state>` and the copy test. */
export const FINISH_UPDATE_STATES = ['loading', 'could-not-plan', 'planned', 'choose', 'changed', 'running', 'done', 'counts-differ', 'failed', 'undo', 'undoing', 'undone', 'undo-failed', 'someone-finished'];
export const FINISH_UPDATE_SETUP_STATES = ['loading', 'could-not-plan', 'planned', 'choose', 'running', 'done', 'failed', 'someone-finished'];
/** Phase 3's form chooses no one: the person its record is for is the one whose agent it is. */
export const FINISH_UPDATE_AGENT_STATES = ['loading', 'could-not-plan', 'planned', 'changed', 'running', 'done', 'counts-differ', 'failed', 'undo', 'undoing', 'undone', 'undo-failed', 'someone-finished'];
/** Phase 4's form chooses no one: the adopted person keeps dev-system/github-browser in place. */
export const FINISH_UPDATE_BROWSER_STATES = ['loading', 'could-not-plan', 'planned', 'changed', 'running', 'done', 'counts-differ', 'failed', 'undo', 'undoing', 'undone', 'undo-failed', 'someone-finished'];
/** Phase 5's form chooses no one: the adopted person's workspaces move into their own Rancher project. */
export const FINISH_UPDATE_PROJECT_STATES = ['loading', 'could-not-plan', 'planned', 'changed', 'running', 'done', 'counts-differ', 'failed', 'undo', 'undoing', 'undone', 'undo-failed', 'someone-finished'];

/** Phase 2's steps, in registry order: what Undo restores, last first, where no step is phase 3's. */
export const FINISH_UPDATE_PHASE2 = ['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs'];


/** "1 workspace", "26 workspaces". */
function finishUpdateCount(n, one, many) {
  return `${ n } ${ n === 1 ? one : many }`;
}

/** "a, b and c". */
function finishUpdateList(parts) {
  return parts.length > 1 ? `${ parts.slice(0, -1).join(', ') } and ${ parts[parts.length - 1] }` : parts.join('');
}

// ── The facts ────────────────────────────────────────────────────────────────────────────────────────

/**
 * Whether GET /system/migrations says a step is left: some entry is not applied by 2.8's rule, phase 1's included.
 * A dev-api older than phase 2 answers no `applied` at all, and says nothing is left.
 */
export function finishUpdateLeft(migrations) {
  const list = Array.isArray(migrations) ? migrations : [];

  return list.some((e) => typeof e?.applied === 'boolean') && list.some((e) => e && e.applied !== true);
}

/** The names of the entries GET /system/migrations tags with `phase` (multi-user phase 3, plan 2.10), in registry order. */
export function finishUpdatePhaseSteps(migrations, phase) {
  return (Array.isArray(migrations) ? migrations : []).filter((e) => e && e.phase === phase).map((e) => String(e.name));
}

/**
 * The steps Undo restores, last first once reversed: phase 4's `browser-adopt` where the registry has it (Undo in
 * phase 4 is scoped strictly to phase 4), else phase 3's two where the registry has them, else phase 2's.
 */
export function finishUpdateUndoSteps(migrations) {
  const p5 = finishUpdatePhaseSteps(migrations, 5);

  if (p5.length) {
    return p5;
  }
  const p4 = finishUpdatePhaseSteps(migrations, 4);

  if (p4.length) {
    return p4;
  }
  const own = finishUpdatePhaseSteps(migrations, 3);

  return own.length ? own : [...FINISH_UPDATE_PHASE2];
}

/**
 * The steps the whole Finish counts in its form, for "Step 1 of N": phase 5's in the `project` form, phase 4's in the
 * `browser` form, phase 3's in the `agent` form, phase 2's otherwise.
 */
export function finishUpdateOwnSteps(migrations, form) {
  if (form === 'project') {
    return finishUpdatePhaseSteps(migrations, 5);
  }
  if (form === 'browser') {
    return finishUpdatePhaseSteps(migrations, 4);
  }

  return form === 'agent' ? finishUpdatePhaseSteps(migrations, 3) : [...FINISH_UPDATE_PHASE2];
}

/**
 * Which form Finish takes: `project` when every step left is phase 5's (`project-adopt`), `browser` when every step
 * left is phase 4's (`browser-adopt`), `agent` when every step left is phase 3's, `setup` when there is nothing to
 * adopt, else `needed`.
 */
export function finishUpdateFormFrom(migrations, me) {
  const list = Array.isArray(migrations) ? migrations : [];
  const left = finishUpdatePending(list);
  const adopt = list.find((e) => e?.name === 'person-adopt');

  if (left.length && left.every((e) => e.phase === 5)) {
    return 'project';
  }
  if (left.length && left.every((e) => e.phase === 4)) {
    return 'browser';
  }
  if (left.length && left.every((e) => e.phase === 3)) {
    return 'agent';
  }

  return adopt?.setup || me?.finish === 'setup' ? 'setup' : 'needed';
}

/**
 * Whether Undo is offered after Finish (R1, design 2.1): every step applied, the person's adoption among them, and it
 * was an update's. A setup's Finish offers none: Undo would only bring the card back for everyone (design review R3-B1).
 */
export function finishUpdateUndoable(migrations) {
  const list = Array.isArray(migrations) ? migrations : [];
  const adopt = list.find((e) => e?.name === 'person-adopt');

  return FINISH_UPDATE_UNDO && !!adopt && adopt.applied === true && !adopt.setup && !finishUpdateLeft(list) && !list.some((e) => e?.running);
}

/**
 * What Undo asks one step's restore for (2.8; phase2-checks "Finish on N=14"): exactly the runner's `restorable`, the
 * items whose newest apply is not yet put back, from whichever kept plan run applied them. What never applied (an
 * apply that failed or never ran) is not on it, so it is never Undo's to put back, nor an Undo failure.
 */
export function finishUpdateUndoAsk(entry) {
  return (Array.isArray(entry?.restorable) ? entry.restorable : []).filter((id) => typeof id === 'string' && id);
}

/**
 * What a step's restore left in place, `[{ id, why }]`: each asked item still `restorable` afterwards, with the
 * runner's `restoreFailed` reason. A failed restore stays restorable, so Try again asks for it again.
 */
export function finishUpdateUndoFailed(after, ids) {
  const left = new Set(Array.isArray(after?.restorable) ? after.restorable : []);

  return (ids || []).filter((id) => left.has(id)).map((id) => ({ id, why: String(after?.restoreFailed?.[id] || '') }));
}

/** The entries Finish plans and applies, in registry order: every one that is not applied. */
export function finishUpdatePending(migrations) {
  return (Array.isArray(migrations) ? migrations : []).filter((e) => e && e.applied !== true);
}

/**
 * The entries in the order the sheet applies them: phase 2's five first (FINISH_UPDATE_PHASE2, what the gate and the next
 * release's hold wait on), then every other in registry order. A Rancher updated from before multi-user phase 1 has
 * phase 1's steps left too, and rancher-tokens checks each token in its workspace's running pod: ahead of the gate's
 * steps, one stopped workspace kept everyone's work closed, with no person route open to start it.
 */
export function finishUpdateOrdered(migrations) {
  const list = Array.isArray(migrations) ? migrations : [];
  const gate = (e) => FINISH_UPDATE_PHASE2.includes(e?.name);

  return [...list.filter(gate), ...list.filter((e) => !gate(e))];
}

/**
 * The whole Finish's steps by name, in registry order, for the sheet's "Step 4 of 5" (design review R5-S1): `own` (phase
 * 2's steps), applied or not, and every other entry not applied. Carried on after a stop, the count is the same.
 */
export function finishUpdateWhole(migrations, own) {
  const mine = new Set(Array.isArray(own) ? own : []);

  return (Array.isArray(migrations) ? migrations : []).filter((e) => e && (mine.has(e.name) || e.applied !== true)).map((e) => String(e.name));
}

/**
 * The migrations a chart's `dev.rancher.io/needs-migration` names that are not applied, so R1 does not install it
 * (P2.13 part 3, P2.15). One that GET /system/migrations does not list, or a list that could not be read, holds it.
 */
export function finishUpdateHeld(migrations, needs) {
  const wanted = (Array.isArray(needs) ? needs : []).map(String).filter(Boolean);

  if (!wanted.length) {
    return [];
  }
  const list = Array.isArray(migrations) ? migrations : [];

  return wanted.filter((name) => list.find((e) => e?.name === name)?.applied !== true);
}

/** A chart annotation's list: "person-adopt, owners" as names. */
export function finishUpdateNeedsOf(annotation) {
  return String(annotation || '').split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * What becomes the adopted person's, by tile kind, from each planned entry's `count` (the module's count of what its
 * plan moves). Two entries may count the same kind, so each kind takes the largest; kinds with none are left out.
 * person-adopt counts only what the person takes over; the owners and automation steps count every person's records
 * they move, other people's too, so once person-adopt has a count its kinds are its alone (N=24).
 */
export function finishUpdateTiles(migrations) {
  const tiles = {};
  const shown = new Set(FINISH_UPDATE_TILES.map(([kind]) => kind));
  const list = Array.isArray(migrations) ? migrations : [];
  const adopt = list.find((e) => e?.name === 'person-adopt' && e.count && typeof e.count === 'object');

  for (const e of list) {
    for (const [counted, value] of Object.entries(e?.count && typeof e.count === 'object' ? e.count : {})) {
      const kind = FINISH_UPDATE_TILE_SAME[counted] || counted;
      const n = Number(value);

      if (adopt && e !== adopt && FINISH_UPDATE_TILE_ADOPTED.includes(kind)) {
        continue;
      }
      if (shown.has(kind) && Number.isInteger(n) && n > 0 && n > (tiles[kind] || 0)) {
        tiles[kind] = n;
      }
    }
  }

  return tiles;
}

/** "26 workspaces, 59 conversations, 214 notes, 5 automations and 9 connections", or '' with none. */
export function finishUpdateTilesLine(tiles) {
  return finishUpdateList(FINISH_UPDATE_TILES.filter(([kind]) => tiles?.[kind] > 0).map(([kind, one, many]) => finishUpdateCount(tiles[kind], one, many)));
}

/** The tiles as UiFacts rows. */
export function finishUpdateTileRows(tiles) {
  return FINISH_UPDATE_TILES.filter(([kind]) => tiles?.[kind] > 0).map(([kind, one, many]) => ({ k: tiles[kind] === 1 ? one : many, v: String(tiles[kind]) }));
}

/**
 * The person-adopt plan's choice (P2.3): the one person it adopts, the chooser's candidates (two or more) with the one
 * it preselects, its hint, and how many other people keep what is theirs (its `new` items) with who they are.
 */
export function finishUpdateChoice(report) {
  const r = report || {};
  const items = Array.isArray(r.items) ? r.items : [];
  const candidates = (Array.isArray(r.candidates) ? r.candidates : []).filter((c) => c?.userId).map((c) => ({
    userId: String(c.userId), name: String(c.name || c.username || c.userId), username: String(c.username || ''), preselected: !!c.preselected,
  }));
  const adopt = items.find((i) => i?.kind === 'adopt');
  const others = items.filter((i) => i?.kind === 'new');
  // One candidate is asked for too when the plan's hint says the work's owner is not among them (person-adopt's).
  const asks = candidates.length >= 2 || (candidates.length === 1 && !!r.hint);

  return {
    adopt:      adopt ? { userId: String(adopt.userId || ''), name: String(adopt.name || adopt.username || '') } : null,
    candidates: asks ? candidates : [],
    picked:     asks ? candidates.find((c) => c.preselected)?.userId || '' : '',
    hint:       String(r.hint || ''),
    others:     others.length,
    // A pick in the chooser may be one of them, and is then not one of the others (design review R5-M1).
    otherIds:   others.map((i) => String(i.userId || '')).filter(Boolean),
  };
}

/**
 * Whose person-adopt's record is once the step is applied, for a Finish carried on after a stop, which does not plan it
 * again (design review R4-M4). `kept` is GET /system/migrations/person-adopt's `report`, the plan run it was applied
 * from: the person is the one its apply adopted, which is whom the record is for, else the `adopt` item of a plan made
 * since (person-adopt's plan names the adopted person). Never a fresh choice: no candidates, nothing to pick.
 */
export function finishUpdateAdopted(kept) {
  const report = kept?.report || {};
  const items = Array.isArray(report.items) ? report.items : [];
  const named = items.filter((i) => i?.kind === 'adopt');
  const userId = String(kept?.results?.adopt?.userId || named[0]?.userId || '');
  const one = userId ? [...named, ...(Array.isArray(report.candidates) ? report.candidates : [])].find((c) => c?.userId === userId) : null;

  return {
    adopt:      one ? { userId, name: String(one.name || one.username || '') } : null,
    candidates: [],
    picked:     '',
    hint:       '',
    others:     items.filter((i) => i?.kind === 'new' && i.userId !== userId).length,
  };
}

/** A snapshot's kind as one number: a count, or how many entries a per-store or per-document map holds. */
function finishUpdateAmount(value) {
  if (Number.isInteger(value)) {
    return value;
  }
  if (value && typeof value === 'object') {
    return Object.values(value).reduce((sum, v) => sum + (Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 1), 0);
  }

  return null;
}

/**
 * The first kind `/system/counts` read differently after Finish than before it (M8), as `{ kind, before, after }`, or
 * null when every kind both snapshots could read is the same. A kind either could not read decides nothing.
 */
export function finishUpdateCountsDiffer(before, after) {
  const a = before?.counts || {};
  const b = after?.counts || {};

  for (const kind of Object.keys(FINISH_UPDATE_COUNT_WORDS)) {
    const was = finishUpdateAmount(a[kind]);
    const now = finishUpdateAmount(b[kind]);

    if (was !== null && now !== null && was !== now) {
      return { kind, before: was, after: now };
    }
  }

  return null;
}

// ── The words ────────────────────────────────────────────────────────────────────────────────────────

/** The Undo states' title (the designer's captures review, M3): what that sheet is, not the step it undoes. */
export const FINISH_UPDATE_UNDO_TITLE = 'Undo finishing the update';

/** Whose the work or the agent becomes: "yours", or "Alex Chen's". */
function finishUpdateWhose(name, mine) {
  return mine || !name ? 'yours' : `${ name }'s`;
}

/**
 * The agent the `agent` form gives sign-ins to (design review of phase 3, 6.4 and 10): "your agent", "Alex Chen's
 * agent", or, with the person unread and not known to be the viewer, "Workbench's first agent".
 */
function finishUpdateAgentOf(person, mine) {
  if (mine) {
    return 'your agent';
  }

  return person?.name ? `${ person.name }'s agent` : 'Workbench\'s first agent';
}

/**
 * Whose GitHub browser the `browser` form adopts (phase 4 design review §2.2):
 *   mine:   { subject: 'your GitHub browser', alone: 'yours alone', session: 'your GitHub browser session' }
 *   named:  { subject: "Alex Chen's GitHub browser", alone: 'theirs alone', session: "Alex Chen's GitHub browser session" }
 *   unread: { subject: "Workbench's first GitHub browser", alone: "its owner's alone", session: "Workbench's first GitHub browser session" }
 */
function finishUpdateBrowserOf(person, mine) {
  if (mine) {
    return { subject: 'your GitHub browser', session: 'your GitHub browser session', alone: 'yours alone' };
  }
  if (person?.name) {
    return { subject: `${ person.name }'s GitHub browser`, session: `${ person.name }'s GitHub browser session`, alone: 'theirs alone' };
  }

  return { subject: 'Workbench\'s first GitHub browser', session: 'Workbench\'s first GitHub browser session', alone: 'its owner\'s alone' };
}

/**
 * Whose workspaces the `project` form adopts (phase 5 design review §2.2):
 *   mine:   { subject: 'your workspaces', target: 'your own Rancher project' }
 *   named:  { subject: "Alex Chen's workspaces", target: 'their own Rancher project' }
 *   unread: { subject: "Workbench's first workspaces", target: "their owner's own Rancher project" }
 */
function finishUpdateProjectOf(person, mine) {
  if (mine) {
    return { subject: 'your workspaces', target: 'your own Rancher project' };
  }
  if (person?.name) {
    return { subject: `${ person.name }'s workspaces`, target: 'their own Rancher project' };
  }

  return { subject: 'Workbench\'s first workspaces', target: 'their owner\'s own Rancher project' };
}

/**
 * What becomes whose, once a person is named (design review R5-M1): everything, or with other people who keep their
 * own, everything else.
 */
function finishUpdateBecomes(others, whose) {
  if (!(others > 0)) {
    return [`Everything here today becomes ${ whose }.`];
  }

  return [others === 1 ? 'The 1 other person who used Workbench here keeps their own work.' : `The ${ others } other people who used Workbench here keep their own work.`, `Everything else here becomes ${ whose }.`];
}

/**
 * The sheet in one state, as blocks the sheet draws in order and the one control at its foot. `run` is
 * finish-update.ts's state (or a preview's): `{ form, state, steps, total, done, failedAt, reason, tiles, choice,
 * picked, changed, differ, me, undo, backTo }`. `done` and `failedAt` count `steps`, the steps left when it was planned.
 *
 * Blocks: `{ kind: 'text'|'secondary'|'heading'|'muted', text }`, `{ kind: 'facts', rows }`, `{ kind: 'loading', text }`,
 * `{ kind: 'status', state, text, strong?, fix? }`, `{ kind: 'progress', value, max }` and
 * `{ kind: 'chooser', label, hint, options: [{ value, label }], value }`. The face: `{ face: { id, label }, faceOff,
 * busy, done, doneLabel, caret }`.
 */
export function finishUpdateSheet(run) {
  const r = run || {};
  const setup = r.form === 'setup';
  const agent = r.form === 'agent';
  const browser = r.form === 'browser';
  const project = r.form === 'project';
  const singleStep = agent || browser || project;
  // Undo only in a release that has it (R2-F2): a run or a preview that says otherwise cannot turn it on.
  const undo = FINISH_UPDATE_UNDO && (r.undo === undefined || !!r.undo);
  const choice = r.choice || { adopt: null, candidates: [], picked: '', hint: '', others: 0 };
  const picked = choice.candidates.find((c) => c.userId === r.picked) || null;
  const person = choice.candidates.length ? picked : choice.adopt;
  const mine = !!person && !!r.me && person.userId === r.me;
  const others = Math.max(0, (choice.others || 0) - (person && (choice.otherIds || []).includes(person.userId) ? 1 : 0));
  const steps = Array.isArray(r.steps) ? r.steps : [];
  // Counted in the whole Finish (design review R5-S1): each step left has its place in it (`at`, finish-update.ts), so
  // a Finish carried on after a stop at step 4 runs "Step 4 of 5", not "Step 1 of 2". A preview's steps have none.
  const total = Math.max(1, Number(r.total) || 0, steps.length);
  const place = (k) => Math.min(total, Number(steps[Math.min(k, steps.length) - 1]?.at) || k);
  const step = place((r.done || 0) + 1);
  const blocks = [];
  const out = {
    title: setup ? 'Finish setting up' : 'Finish the update', blocks, face: { id: 'finish', label: setup ? 'Finish setting up' : 'Finish the update' }, faceOff: false, busy: false, done: false, doneLabel: '', caret: [],
  };
  const options = choice.candidates.map((c) => ({ value: c.userId, label: c.username ? `${ c.name } (${ c.username })` : c.name }));
  const head = () => {
    if (project) {
      const p = finishUpdateProjectOf(person, mine);

      blocks.push({ kind: 'text', text: `This step moves ${ p.subject } into ${ p.target }.` });
      blocks.push({ kind: 'secondary', text: 'From now on each person\'s workspaces live in their own Rancher project. Running workspaces restart once; open conversations keep running, and your files stay where they are.' });

      return;
    }
    if (browser) {
      const b = finishUpdateBrowserOf(person, mine);

      blocks.push({ kind: 'text', text: `This step makes ${ b.session } ${ b.alone }.` });
      blocks.push({ kind: 'secondary', text: 'From now on each person\'s agents use only their own GitHub browser. Nobody signs in again, and nothing you see changes.' });

      return;
    }
    if (agent) {
      // Whose agent it is, for someone finishing for them (design review of phase 3, 6.4). No heading, tiles or chooser.
      blocks.push({ kind: 'text', text: `This step gives ${ finishUpdateAgentOf(person, mine) } its own Claude Code sign-in and Rancher access.` });
      blocks.push({ kind: 'secondary', text: 'From now on each agent uses only its own person\'s sign-ins. Nobody signs in again, and nothing you see changes.' });

      return;
    }
    if (setup) {
      blocks.push({ kind: 'text', text: 'This step says whose the agent Workbench set up is.' });
      blocks.push({ kind: 'secondary', text: `${ person && !mine ? `It acts as ${ person.name }, with their access.` : 'It acts as you, with your access.' } Everyone else gets an agent of their own when they first use one.` });

      return;
    }
    blocks.push({ kind: 'text', text: 'This step says whose the work on this Rancher is.' });
    blocks.push({ kind: 'secondary', text: ['From now on, each person who uses Workbench here sees only their own work.', ...person ? finishUpdateBecomes(others, finishUpdateWhose(person.name, mine)) : []].join(' ') });
  };
  const chooser = () => {
    if (!choice.candidates.length || singleStep) {
      return;
    }
    blocks.push(setup ? {
      kind: 'chooser', label: 'Whose is the agent here?', hint: 'It acts as them, with their access.', options, value: r.picked || '',
    } : {
      kind: 'chooser', label: 'Whose is the work here today?', hint: choice.hint || 'The person who has used Workbench on this Rancher until now.', options, value: r.picked || '',
    });
  };
  const counts = () => {
    const rows = finishUpdateTileRows(r.tiles);

    if (setup || singleStep) {
      return;
    }
    if (rows.length) {
      // Before a pick the chooser has just asked whose it is: the tiles are "theirs", whoever is picked.
      blocks.push({ kind: 'heading', text: person ? `What becomes ${ finishUpdateWhose(person.name, mine) }` : 'What becomes theirs' });
      blocks.push({ kind: 'facts', rows });
    }
    // Before a pick only: once someone is named, the line above says who keeps their own (design review R5-M1).
    if (choice.others > 0 && !person) {
      blocks.push({ kind: 'muted', text: choice.others === 1 ? '1 other person who used Workbench here keeps what is theirs.' : `${ choice.others } other people who used Workbench here keep what is theirs.` });
    }
  };

  switch (r.state) {
  case 'loading':
    blocks.push({ kind: 'loading', text: 'Checking what is on this Rancher…' });
    out.faceOff = true;
    break;
  case 'could-not-plan':
    blocks.push({
      kind: 'status', state: 'error', text: 'Workbench could not check what is on this Rancher.', fix: 'Nothing has changed.',
    });
    out.face = { id: 'plan', label: 'Try again' };
    break;
  case 'planned':
  case 'choose':
  case 'changed':
    head();
    // After the sheet's two lines, which say what it is (the designer's captures review, M4), before what it shows.
    if (r.changed || r.state === 'changed') {
      // The agent and browser forms show no numbers to be new.
      blocks.push({ kind: 'status', state: 'info', text: singleStep ? 'Something changed while this was open. Workbench checked again.' : 'Something changed while this was open. The numbers are new.' });
    }
    chooser();
    counts();
    out.faceOff = !singleStep && choice.candidates.length > 0 && !picked;
    break;
  case 'running':
    if (setup) {
      blocks.push({ kind: 'status', state: 'running', text: 'Finishing setup…' });
    } else {
      blocks.push({
        kind: 'status', state: 'running', text: 'Finishing the update…', fix: `Step ${ step } of ${ total }. Keep this page open until it's done.`,
      });
      blocks.push({ kind: 'progress', value: (r.done || 0) < steps.length ? step - 1 : total, max: total });
    }
    out.face = { id: 'finish', label: 'Finishing…' };
    out.busy = true;
    break;
  case 'done':
    if (setup) {
      blocks.push({
        kind: 'status', state: 'ok', strong: true, text: 'Workbench is set up.', fix: person && !mine ? `The agent here acts as ${ person.name }.` : 'The agent here acts as you.',
      });
    } else {
      // The agent and browser forms move no tile kind: everything is where it was, with no list.
      const line = singleStep ? '' : finishUpdateTilesLine(r.tiles);

      blocks.push({
        kind: 'status', state: 'ok', strong: true, text: 'The update is finished.', fix: line ? `Everything is where it was: ${ line }.` : 'Everything is where it was.',
      });
      out.caret = undo ? [{ id: 'undo', label: 'Undo this step' }] : [];
    }
    out.face = { id: 'close', label: 'Finished' };
    out.done = true;
    out.doneLabel = 'Finished';
    break;
  case 'counts-differ': {
    const d = r.differ;
    const words = d ? FINISH_UPDATE_COUNT_WORDS[d.kind] || [d.kind, d.kind] : null;
    const which = d ? `${ finishUpdateCount(d.before, words[0], words[1]) } before, ${ d.after } now. ` : '';

    // Without Undo (R2, R2-F2): put back by going back to the version before and undoing the step there, when there is
    // one, and only if something looks wrong; with none, nothing to press, so no face and × is the way out.
    const back = !undo && r.backTo ? ` If something looks wrong, go back to ${ r.backTo } and undo this step there.` : '';

    blocks.push({
      kind: 'status', state: 'warn', strong: true, text: 'Something is not where it was.', fix: undo ? `${ which }Workbench still has everything from before this step. If something looks wrong, Undo puts it all back.` : `${ which }Workbench still has everything from before this step.${ back }`,
    });
    out.face = undo ? { id: 'undo-confirmed', label: 'Undo' } : r.backTo ? { id: 'go-back', label: `Go back to ${ r.backTo }…`, version: r.backTo } : null;
    break;
  }
  case 'failed':
    if (setup) {
      blocks.push({
        kind: 'status', state: 'error', strong: true, text: 'Setup didn\'t finish.', fix: 'Nothing was changed. Try again.',
      });
    } else {
      const at = r.failedAt ? place(r.failedAt) : step;

      blocks.push({
        kind: 'status', state: 'error', strong: true, text: `The update stopped at step ${ at } of ${ total }.`, fix: `Nothing was lost. Try again carries on from step ${ at }.`,
      });
      // Offered at any step, as design 2.1 draws it: a step that stopped partway may have finished some of its items.
      if (undo) {
        out.caret = [{ id: 'undo', label: 'Undo the steps that finished' }];
      } else if (!undo && r.backTo) {
        out.caret = [{ id: 'go-back', label: `Go back to ${ r.backTo }…`, version: r.backTo }];
      }
    }
    out.face = { id: 'finish', label: 'Try again' };
    break;
  // The Undo states are a sheet of their own (the designer's captures review, M3): its own title and its two lines,
  // and once undone, what is true now rather than a warning about what was already done.
  case 'undo':
  case 'undoing':
    out.title = FINISH_UPDATE_UNDO_TITLE;
    blocks.push({ kind: 'text', text: 'This undoes the update\'s last step.' });
    blocks.push({ kind: 'secondary', text: 'Until someone finishes it again, Workbench works as it did before. Nothing is deleted.' });
    out.face = { id: 'undo-confirmed', label: r.state === 'undoing' ? 'Undoing…' : 'Undo' };
    out.busy = r.state === 'undoing';
    break;
  case 'undone':
    out.title = FINISH_UPDATE_UNDO_TITLE;
    blocks.push({
      kind: 'status', state: 'ok', strong: true, text: 'The last step is undone.', fix: 'Workbench works as it did before. You can finish the update again at any time.',
    });
    out.face = { id: 'close', label: 'Undone' };
    out.done = true;
    out.doneLabel = 'Undone';
    break;
  case 'undo-failed':
    out.title = FINISH_UPDATE_UNDO_TITLE;
    blocks.push({
      kind: 'status', state: 'error', strong: true, text: 'Undo didn\'t finish.', fix: 'Nothing was deleted. Try again carries on.',
    });
    out.face = { id: 'undo-confirmed', label: 'Try again' };
    break;
  case 'someone-finished':
    blocks.push({ kind: 'status', state: 'info', text: 'Someone finished this while it was open.' });
    out.face = { id: 'close', label: 'Finished' };
    out.done = true;
    out.doneLabel = 'Finished';
    break;
  default:
    break;
  }

  return out;
}

/**
 * The setup gate's `finish` card (design review R2-B1, R2-B4, R3.1, R3-B1): its heading, text, face, caret and the
 * note B copies. `admin` says which form; `backTo` is the version Go back offers, '' for none; `link` is My Work's
 * address on this Rancher.
 */
export function finishUpdateCard({
  form = 'needed', admin = false, backTo = '', link = '',
} = {}) {
  const setup = form === 'setup';
  const back = admin && backTo ? [{ id: 'go-back', label: `Go back to ${ backTo }…`, version: backTo }] : [];

  if (admin) {
    return setup ? {
      heading: 'One step left to set up Workbench', text: 'Workbench keeps each person\'s work and agent separate. This step says whose the agent it set up is.', face: { id: 'finish', label: 'Finish setting up' }, menu: back, note: '',
    } : {
      heading: 'One step left to finish this update', text: 'Workbench now keeps each person\'s work separate. This step says whose the work here is. Until then, Workbench shows you none of it.', face: { id: 'finish', label: 'Finish the update' }, menu: back, note: '',
    };
  }
  const menu = [{ id: 'copy', label: 'Copy a note for your administrator' }, { id: 'back', label: 'Back to Rancher' }];

  return setup ? {
    heading: 'Workbench is being set up', text: 'An administrator needs to finish setting it up, on any Workbench page.', face: { id: 'retry', label: 'Try again' }, menu, note: `Workbench on this Rancher needs one more step to finish setting up. Could you open ${ link }? It shows the step.`,
  } : {
    heading: 'Workbench is finishing an update', text: 'An administrator needs to finish it, on any Workbench page.', face: { id: 'retry', label: 'Try again' }, menu, note: `Workbench on this Rancher needs one more step to finish its update. Could you open ${ link }? It shows the step.`,
  };
}

/** The ready card's line before Continue (design review R3-B1): with `setup`, it names the step Continue opens. */
export function finishUpdateReadyLine(form) {
  return form === 'setup' ? 'Next, say whose the agent here is. Then connect GitHub so My Work can list your pull requests and issues.' : 'Next, connect GitHub so My Work can list your pull requests and issues.';
}

/** The agent panel's waiting state (design review R2-B2, R3-B1), for P2.13 part 2's AgentPanel. */
export function finishUpdatePanel(form) {
  return form === 'setup' ? {
    text: 'The agent is waiting for Workbench\'s setup to be finished.', fix: 'That step says whose the agent is.', face: { id: 'finish', label: 'Finish setting up' },
  } : {
    text: 'The agent is waiting for Workbench\'s update to be finished.', fix: 'Nothing here is lost.', face: { id: 'finish', label: 'Finish the update' },
  };
}

/**
 * The version section's `finish` state (design 2.1): its status, its line and its face, and the line when a newer version
 * waits. The `agent` form names whose agent it is (design review of phase 3, 6.4): `person` is the adopted person
 * (`{ userId, name }`, null unread) and `mine` whether that is the viewer. The bell is phase 2's.
 */
export function finishUpdateVersion(form, version, { person = null, mine = false } = {}) {
  if (form === 'project') {
    const p = finishUpdateProjectOf(person, mine);

    return {
      status: 'One step left', text: `One more step moves ${ p.subject } into ${ p.target }.`, fix: 'Until then Workbench works as it does now.', face: { id: 'finish', label: 'Finish the update' }, bell: `Workbench ${ version } needs one more step to finish its update.`, newer: 'Finish this update before installing the next one.',
    };
  }
  if (form === 'browser') {
    const b = finishUpdateBrowserOf(person, mine);

    return {
      status: 'One step left', text: `One more step makes ${ b.subject } ${ b.alone }, as everyone else has their own.`, fix: 'Until then Workbench works as it does now.', face: { id: 'finish', label: 'Finish the update' }, bell: `Workbench ${ version } needs one more step to finish its update.`, newer: 'Finish this update before installing the next one.',
    };
  }
  if (form === 'agent') {
    return {
      status: 'One step left', text: `One more step gives ${ finishUpdateAgentOf(person, mine) } sign-ins of its own, as everyone else's has.`, fix: 'Until then Workbench works as it does now.', face: { id: 'finish', label: 'Finish the update' }, bell: `Workbench ${ version } needs one more step to finish its update.`, newer: 'Finish this update before installing the next one.',
    };
  }

  return form === 'setup' ? {
    status: 'One step left', text: 'One more step says whose the agent on this Rancher is.', fix: '', face: { id: 'finish', label: 'Finish setting up' }, bell: 'Workbench needs one more step to finish setting up.', newer: 'Finish setting up before installing a newer version.',
  } : {
    status: 'One step left', text: 'One more step says whose the work on this Rancher is.', fix: 'Until then Workbench works as it did.', face: { id: 'finish', label: 'Finish the update' }, bell: `Workbench ${ version } needs one more step to finish its update.`, newer: 'Finish this update before installing the next one.',
  };
}

/** The FYI item when someone else's Finish adopted this person (design S9, design review R3-B1). */
export function finishUpdateFinishedBy(finishedBy) {
  const name = String(finishedBy?.name || '').trim() || 'An administrator';

  return finishedBy?.setup ? `${ name } finished setting up Workbench. The agent here acts as you.` : `${ name } finished Workbench's update. The work that was here is yours.`;
}

// ── Previews ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Previews of an update's sheet beside its states (design review R5): the plan with nobody else's work here and with
 * one other person's (R5-M1), and a run carried on after a stop at step 4 of 5 (R5-S1).
 */
export const FINISH_UPDATE_PREVIEW_VARIANTS = {
  'planned-alone':     { state: 'planned', others: 0 },
  'planned-one':       { state: 'planned', others: 1 },
  'running-carried':   { state: 'running', from: 4 },
  // Phase 3's form as someone finishing for the adopted person sees it (design review of phase 3, 6.4).
  'agent-planned-for':   { state: 'planned', form: 'agent', me: 'u-dana' },
  // Phase 4's form as someone finishing for the adopted person sees it (design review §2.2).
  'browser-planned-for': { state: 'planned', form: 'browser', me: 'u-dana' },
  // Phase 5's form as someone finishing for the adopted person sees it (phase 5 design review §2.2).
  'project-planned-for': { state: 'planned', form: 'project', me: 'u-dana' },
};

/**
 * The run `?finish-preview=<state>` (and `setup-<state>`, `agent-<state>`, `browser-<state>`, `project-<state>`, and a variant's id) draws: what a Rancher
 * with A's work and two other people would give in that state, run through the same words, so each state can be
 * captured without a cluster. Null for an id that is not one. A preview changes what is drawn and nothing else.
 */
export function finishUpdatePreview(id) {
  const asked = String(id || '');
  const variant = Object.prototype.hasOwnProperty.call(FINISH_UPDATE_PREVIEW_VARIANTS, asked) ? FINISH_UPDATE_PREVIEW_VARIANTS[asked] : null;
  const setup = !variant && asked.startsWith('setup-');
  const agent = variant ? variant.form === 'agent' : asked.startsWith('agent-');
  const browser = variant ? variant.form === 'browser' : asked.startsWith('browser-');
  const project = variant ? variant.form === 'project' : asked.startsWith('project-');
  const state = variant ? variant.state : (browser || project) ? asked.slice(8) : setup || agent ? asked.slice(6) : asked;

  if (!(setup ? FINISH_UPDATE_SETUP_STATES : project ? FINISH_UPDATE_PROJECT_STATES : browser ? FINISH_UPDATE_BROWSER_STATES : agent ? FINISH_UPDATE_AGENT_STATES : FINISH_UPDATE_STATES).includes(state)) {
    return null;
  }
  if (project) {
    return {
      form:     'project',
      state,
      steps:    [{ name: 'project-adopt', hash: '', at: 1 }],
      total:    1,
      done:     0,
      failedAt: state === 'failed' ? 1 : 0,
      reason:   state === 'could-not-plan' ? 'dev-api answered 503: no endpoints available for service "dev-api"' : state === 'failed' ? `${ FINISH_UPDATE_PROJECT_LABEL }: the apiserver answered 409.` : state === 'undo-failed' ? 'The record could not be put back: the apiserver answered 409.' : '',
      tiles:    {},
      choice:   {
        adopt: { userId: 'u-alex', name: 'Alex Chen' }, candidates: [], picked: '', hint: '', others: 0,
      },
      picked:  '',
      changed: state === 'changed',
      differ:  state === 'counts-differ' ? { kind: 'projectedWorkspaces', before: 3, after: 2 } : null,
      me:      variant?.me || 'u-alex',
      backTo:  '0.3.920',
      preview: asked,
    };
  }
  if (browser) {
    return {
      form:     'browser',
      state,
      steps:    [{ name: 'browser-adopt', hash: '', at: 1 }],
      total:    1,
      done:     0,
      failedAt: state === 'failed' ? 1 : 0,
      reason:   state === 'could-not-plan' ? 'dev-api answered 503: no endpoints available for service "dev-api"' : state === 'failed' ? `${ FINISH_UPDATE_BROWSER_LABEL }: the apiserver answered 409.` : state === 'undo-failed' ? 'The record could not be put back: the apiserver answered 409.' : '',
      tiles:    {},
      choice:   {
        adopt: { userId: 'u-alex', name: 'Alex Chen' }, candidates: [], picked: '', hint: '', others: 0,
      },
      picked:  '',
      changed: state === 'changed',
      differ:  state === 'counts-differ' ? { kind: 'browserContexts', before: 2, after: 1 } : null,
      me:      variant?.me || 'u-alex',
      backTo:  '0.3.916',
      preview: asked,
    };
  }
  if (agent) {
    // Phase 3's two steps over A's finished update: A is the adopted person, and nobody is chosen.
    return {
      form:     'agent',
      state,
      steps:    ['agent-login', 'agent-credential'].map((name, i) => ({ name, hash: '', at: i + 1 })),
      total:    2,
      done:     state === 'running' ? 1 : 0,
      failedAt: state === 'failed' ? 2 : 0,
      reason:   state === 'could-not-plan' ? 'dev-api answered 503: no endpoints available for service "dev-api"' : state === 'failed' ? 'The agent\'s Rancher token could not be written: the apiserver answered 409.' : state === 'undo-failed' ? 'The record could not be put back: the apiserver answered 409.' : '',
      tiles:    {},
      choice:   {
        adopt: { userId: 'u-alex', name: 'Alex Chen' }, candidates: [], picked: '', hint: '', others: 0,
      },
      picked:  '',
      changed: state === 'changed',
      differ:  state === 'counts-differ' ? { kind: 'agentCredential', before: 1, after: 0 } : null,
      me:      variant?.me || 'u-alex',
      backTo:  '0.3.899',
      preview: asked,
    };
  }
  const choose = state === 'choose';
  const steps = ['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs'].map((name) => ({ name, hash: '' }));
  const candidates = setup ? [
    {
      userId: 'u-dana', name: 'Dana Shah', username: 'dshah', preselected: true,
    },
    {
      userId: 'u-alex', name: 'Alex Chen', username: 'achen', preselected: false,
    },
  ] : [
    {
      userId: 'u-alex', name: 'Alex Chen', username: 'achen', preselected: false,
    },
    {
      userId: 'u-dana', name: 'Dana Shah', username: 'dshah', preselected: false,
    },
  ];
  const choice = {
    adopt: setup ? { userId: 'u-dana', name: 'Dana Shah' } : { userId: 'u-alex', name: 'Alex Chen' }, candidates: choose ? candidates : [], picked: '', hint: '', others: setup ? 0 : variant?.others ?? 2,
  };
  // Carried on: the steps left from `from` on, each at its place in the whole Finish, as finish-update.ts plans them.
  const left = variant?.from ? steps.slice(variant.from - 1).map((s, i) => ({ ...s, at: variant.from + i })) : null;

  return {
    form:     setup ? 'setup' : 'needed',
    state,
    steps:    setup ? steps.slice(0, 1) : left || steps,
    total:    steps.length,
    done:     left ? 0 : state === 'running' ? 1 : state === 'failed' ? 2 : 0,
    failedAt: state === 'failed' ? 3 : 0,
    reason:   state === 'could-not-plan' ? 'dev-api answered 503: no endpoints available for service "dev-api"' : state === 'failed' ? 'The store dev-u-u-alex/secrets could not be written: the apiserver answered 409.' : state === 'undo-failed' ? 'The record could not be put back: the apiserver answered 409.' : '',
    tiles:    setup ? {} : {
      workspaces: 26, conversations: 59, notes: 214, automations: 5, connections: 9,
    },
    choice,
    picked:  choose && setup ? 'u-dana' : '',
    changed: state === 'changed',
    differ:  state === 'counts-differ' ? { kind: 'notes', before: 214, after: 213 } : null,
    // A's sheet says "yours"; the chooser is D's, with two people and nobody named (design 2.1).
    me:      setup || choose ? 'u-dana' : 'u-alex',
    backTo:  '0.3.899',
    preview: asked,
  };
}
