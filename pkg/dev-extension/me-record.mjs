// What the page reads in GET /me's answer (multi-user phase 2, P2.2 and P2.13): where the person's own documents are,
// and whether their record is finished. Plain JavaScript importing only finish-update.mjs's words (which import
// nothing), so the page does not carry person-id.mjs and the secret-store rules behind it;
// tests/multiuser-p2-page.test.mjs holds meRecordNamespace to personIdNamespace.

import { finishUpdatePanel } from './finish-update.mjs';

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

/**
 * Which form of Finish the person waits on, from GET /me: `needed` or `setup`, '' when they do not wait (design review
 * R2-B1, R3-B1). Since R2 everyone waits on it alike: R1's legacy record is gone with the standing owner
 * (person-scope.mjs), and a page this new installs only once R1's migrations are applied (package.json's
 * `dev.rancher.io/needs-migration`).
 */
export function meRecordFinishForm(me) {
  if (!me || typeof me !== 'object') {
    return '';
  }

  return me.finish === 'needed' || me.finish === 'setup' ? me.finish : '';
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
export const ME_RECORD_PANEL_PREVIEWS = ['waiting', 'waiting-setup'];

/** The no-access state's words (design review R4-M1, phase 3 design review §11): the gate's, on every Workbench page, and the panel's. */
export const ME_RECORD_NO_ACCESS = { title: 'You can\'t open Workbench', description: 'Ask one of this Rancher\'s administrators to give you access.' };

/**
 * What a Workbench page draws for someone GET /me answers a record who is not an administrator (decision 17, phase 3
 * design review §12): the drawer is theirs and the pages are not yet. The face opens the drawer, on a phone its
 * Conversations; the caret goes back to Rancher.
 */
export const ME_RECORD_DRAWER_ONLY = {
  title:            'Workbench\'s pages aren\'t open to you',
  description:      'Your agent and your conversations are in the agent drawer. Open it here, or press Ctrl+Shift+` on any Rancher page.',
  phoneDescription: 'Your agent and your conversations are in Conversations.',
  face:             'Open the agent drawer',
  phoneFace:        'Open conversations',
  back:             'Back to Rancher',
};

/**
 * What the agent panel draws (P2.7, design B3, design review R2-B2), from:
 *   me, known  GET /me as api.ts meNow holds it
 *   tried      GET /me was asked once and settled, answered or not
 *   finish     /system/health's `update.finish`, or GET /me's 409 (api.ts meNow.finish) for a person health refuses:
 *              'needed', 'setup' or ''
 *   preview    `?drawer-preview=`
 *   noAccess   /live and GET /me both refused (install-state.ts): someone with no road to Workbench (design review R4-M1)
 * The answer is `{ state }`: `no-access` the gate's words, and nothing of the Assistant; `own` today's panel; `other` design B3's line, with `name` (GET /me's `agentFor`, never the
 * person's own `name`); `waiting` R2-B2's line, `setup` for its setup form; `unknown` until GET /me has settled, when
 * nothing agent-only is drawn. GET /me failing (dev-api down) is today's panel unless health says Finish is waiting,
 * so a dev-api outage never hides a person's own conversations.
 */
export function meRecordPanel({
  me = null, known = false, tried = false, finish = '', preview = '', noAccess = false,
} = {}) {
  if (noAccess || preview === 'no-access') {
    return { state: 'no-access' };
  }
  if (ME_RECORD_PANEL_PREVIEWS.includes(preview)) {
    return { state: 'waiting', setup: preview === 'waiting-setup' };
  }
  const own = meRecordAgentOwn(me, known);

  if (own === true) {
    return { state: 'own' };
  }
  if (own === false) {
    const name = typeof me.agentFor === 'string' ? me.agentFor.trim() : '';

    return name ? { state: 'other', name } : { state: 'waiting', setup: me.finish === 'setup' || finish === 'setup' };
  }
  if (!tried) {
    return { state: 'unknown' };
  }

  return finish === 'needed' || finish === 'setup' ? { state: 'waiting', setup: finish === 'setup' } : { state: 'own' };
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
    const waiting = finishUpdatePanel(panel.setup ? 'setup' : 'needed');

    return {
      tone: 'warn', line: waiting.text, fix: waiting.fix, face: waiting.face,
    };
  }

  return null;
}
