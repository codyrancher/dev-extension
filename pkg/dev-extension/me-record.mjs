// What the page reads in GET /me's answer (multi-user phase 2, P2.2 and P2.13): where the person's own documents are,
// and whether their record is finished. Plain JavaScript with no imports, so the page does not carry person-id.mjs
// and the secret-store rules behind it; tests/multiuser-p2-page.test.mjs holds meRecordNamespace to personIdNamespace.

/** The private namespace of Rancher user `id`, or '' for something that is not a user id: person-id.mjs's rule. */
export function meRecordNamespace(id) {
  return /^[a-z0-9]([a-z0-9-]{0,55}[a-z0-9])?$/.test(String(id || '')) ? `dev-u-${ id }` : '';
}

/**
 * The namespace the person's `kind` (`secrets`, `prefs`, `docs` or `automations`) is read from: theirs once the record's
 * `moved` names the kind, '' while it is still where it was before phase 2. An answer for someone other than `owner`
 * (the page's currentOwner) decides nothing.
 */
export function meRecordPlace(me, owner, kind) {
  if (!me || typeof me !== 'object' || !owner || me.owner !== owner || !Array.isArray(me.moved) || !me.moved.includes(kind)) {
    return '';
  }

  return meRecordNamespace(me.userId);
}

/** What GET /me's 409 says is unfinished: `setup`, or `whose` when an administrator is asked first whose the data here is; `needed` is an older dev-api's. */
const ME_RECORD_FINISH = ['setup', 'whose', 'needed'];

/** Which form of an unfinished setup the person waits on, from GET /me, '' when they do not wait. */
export function meRecordFinishForm(me) {
  if (!me || typeof me !== 'object') {
    return '';
  }

  return ME_RECORD_FINISH.includes(me.finish) ? me.finish : '';
}

/** Whether the person's record is finished: GET /me answered a record without `finish` (P2.13 part 2's rule). */
export function meRecordFinished(me) {
  return !!me && typeof me === 'object' && !!me.owner && !meRecordFinishForm(me);
}

/**
 * Whether the person has an agent of their own (design B3, P2.13 part 2): GET /me's `agentPod` is not empty. `known` is
 * whether GET /me has answered (api.ts meNow.known): until it has this is null, neither, so nothing agent-only flashes
 * in or out (design review R2-S1). A dev-api with no GET /me (older than R1) answers no record, and everyone has the
 * agent as before.
 */
export function meRecordAgentOwn(me, known) {
  if (!known) {
    return null;
  }

  return !me || typeof me !== 'object' || !me.owner ? true : !!me.agentPod;
}

/**
 * Whether the person's agent is the adopted one, `dev-agents/agent` (multi-user phase 3, decision 12): only that pod
 * reaches the shared browser's GitHub session and the VPN until phase 4, so only its person is shown them. GET /me's
 * `adopted`; from a dev-api of phase 2, which answers no `adopted`, an agent of one's own is the adopted one, since it
 * was the only one. Null until GET /me answers; true with no record, as meRecordAgentOwn.
 */
export function meRecordAdopted(me, known) {
  const own = meRecordAgentOwn(me, known);

  return own === true && me && typeof me === 'object' && me.owner && typeof me.adopted === 'boolean' ? me.adopted : own;
}

/**
 * Whether a list keeps a row owned by `rowOwner` (design review B4, pm round 2 S5): every row until the person's record
 * is finished (meRecordFinished), then their own — and rows with no owner only when `allowUnowned` is true and the
 * viewer is not a non-adopted user (`me.adopted !== false`). The row's owner is compared as dev-api writes it,
 * canonical (`local---<id>`).
 */
export function meRecordKeeps(me, rowOwner, allowUnowned = true) {
  if (!meRecordFinished(me)) {
    return true;
  }
  if (!rowOwner) {
    return allowUnowned && me.adopted !== false;
  }

  return rowOwner === me.owner;
}

/** `?drawer-preview=` values that draw the panel's waiting state (design review R2-B2 and R3-B1), reading nothing. */
export const ME_RECORD_PANEL_PREVIEWS = ['waiting'];

/** The no-access state's words (design review R4-M1, phase 3 design review §11): the gate's, on every Workbench page, and the panel's. */
export const ME_RECORD_NO_ACCESS = { title: 'You can\'t open Workbench', description: 'Ask one of this Rancher\'s administrators to give you access.' };

/**
 * Who removed the person's access and why, `{ by, reason }`, each '' when not kept, from the ConfigMap of their own
 * record: they may still read it when their role is gone, and with it every answer of dev-api's. Null for no removal.
 */
export function meRecordRemoval(configMap) {
  let record;

  try {
    record = JSON.parse(String(configMap?.data?.['person.json'] || ''));
  } catch {
    return null;
  }

  return record?.state === 'removed' ? { by: String(record.removedByName || ''), reason: String(record.removedReason || '') } : null;
}

/**
 * What the agent panel draws (P2.7, design B3, design review R2-B2), from:
 *   me, known  GET /me as api.ts meNow holds it
 *   tried      GET /me was asked once and settled, answered or not
 *   finish     what is unfinished, by GET /me's 409 (api.ts meNow.finish), or ''
 *   preview    `?drawer-preview=`
 *   noAccess   /live and GET /me both refused (install-state.ts): someone with no road to Workbench (design review R4-M1)
 * The answer is `{ state }`: `no-access` the gate's words, and nothing of the Assistant; `own` today's panel; `other` design B3's line, with `name` (GET /me's `agentFor`, never the
 * person's own `name`); `waiting` that the setup isn't finished; `unknown` until GET /me has settled, when nothing
 * agent-only is drawn. GET /me failing (dev-api down) is today's panel, so an outage never hides a person's own
 * conversations.
 */
export function meRecordPanel({
  me = null, known = false, tried = false, finish = '', preview = '', noAccess = false,
} = {}) {
  if (noAccess || preview === 'no-access') {
    return { state: 'no-access' };
  }
  if (ME_RECORD_PANEL_PREVIEWS.includes(preview)) {
    return { state: 'waiting' };
  }
  const own = meRecordAgentOwn(me, known);

  if (own === true) {
    return { state: 'own' };
  }
  if (own === false) {
    const name = typeof me.agentFor === 'string' ? me.agentFor.trim() : '';

    return name ? { state: 'other', name } : { state: 'waiting' };
  }
  if (!tried) {
    return { state: 'unknown' };
  }

  return { state: ME_RECORD_FINISH.includes(finish) ? 'waiting' : 'own' };
}

/** The panel's words for a state meRecordPanel answered (design B3's line, design review R2-B2 and R3-B1). */
export function meRecordPanelCopy(panel) {
  if (panel?.state === 'no-access') {
    return { tone: 'info', line: ME_RECORD_NO_ACCESS.title, fix: ME_RECORD_NO_ACCESS.description };
  }
  if (panel?.state === 'other') {
    return {
      tone: 'info', line: 'Your own agent isn\'t on this Rancher yet.', fix: `The agent here acts as ${ panel.name }, with their access, so it takes work only from them. You get an agent of your own in a later update.`,
    };
  }
  if (panel?.state === 'waiting') {
    return { tone: 'warn', line: 'Workbench\'s setup isn\'t finished.', fix: 'An administrator finishes it by opening Workbench. Nothing is lost.' };
  }

  return null;
}
