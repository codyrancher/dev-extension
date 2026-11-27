// The workspace page's writes wait for a person's visit (visit-gate.mjs): an automated load, a hidden
// tab and a tab nobody has touched write nothing; a press in a visible tab opens the gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  automationOf, createVisitGate, isPress, AUTOMATION_KEY
} from '../visit-gate.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, '..', rel), 'utf8');

/** A window with just what the gate reads, and a way to fire its events. */
function fakeWindow({
  visible = true, activated = false, search = '', storage = {}, webdriver = false, ua = 'Mozilla/5.0 Chrome/156', marker
} = {}) {
  const listeners = new Map();
  const docListeners = new Map();
  const store = { ...storage };
  const win = {
    location:  { search },
    navigator: { webdriver, userAgent: ua, userActivation: { hasBeenActive: activated } },
    sessionStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => {
        store[k] = String(v);
      },
    },
    document: {
      visibilityState: visible ? 'visible' : 'hidden',
      addEventListener: (t, fn) => docListeners.set(t, fn),
      removeEventListener: (t) => docListeners.delete(t),
    },
    addEventListener:    (t, fn) => listeners.set(t, fn),
    removeEventListener: (t) => listeners.delete(t),
    fire(type, init = {}) {
      listeners.get(type)?.({ type, isTrusted: true, ...init });
    },
    show() {
      win.document.visibilityState = 'visible';
      docListeners.get('visibilitychange')?.();
    },
    store,
    listeners,
  };

  if (marker !== undefined) {
    win.__devAutomation = marker;
  }

  return win;
}

test('an untouched, visible load is not a visit: no write is let through', () => {
  const win = fakeWindow();
  const gate = createVisitGate(win);
  let wrote = 0;

  gate.onVisit(() => wrote++);
  assert.equal(gate.visited(), false);
  assert.equal(wrote, 0);
  assert.equal(gate.state().open, false);
});

test('a press in a visible tab opens the gate, once, and runs what waited', async() => {
  const win = fakeWindow();
  const gate = createVisitGate(win);
  let wrote = 0;

  gate.onVisit(() => wrote++);
  const visit = gate.whenVisited();

  win.fire('pointerdown');
  await visit;
  assert.equal(gate.visited(), true);
  assert.equal(wrote, 1);
  assert.equal(gate.state().reason, 'press');
  // The listeners go once it is open, and a later caller runs at once.
  assert.equal(win.listeners.size, 0);
  gate.onVisit(() => wrote++);
  assert.equal(wrote, 2);
});

test('a key press counts as much as a pointer', () => {
  const win = fakeWindow();
  const gate = createVisitGate(win);

  gate.onVisit(() => {});
  win.fire('keydown');
  assert.equal(gate.visited(), true);
});

test('a tab already activated (a click that navigated here) is a visit at once', () => {
  const gate = createVisitGate(fakeWindow({ activated: true }));

  assert.equal(gate.visited(), true);
  assert.equal(gate.state().reason, 'activation');
});

test('a hidden tab waits, even activated, until it is shown', () => {
  const win = fakeWindow({ visible: false, activated: true });
  const gate = createVisitGate(win);
  let wrote = 0;

  gate.onVisit(() => wrote++);
  assert.equal(gate.visited(), false);
  win.fire('pointerdown');
  assert.equal(wrote, 0);
  win.show();
  assert.equal(wrote, 1);
});

test('a prerender is never a visit', () => {
  const win = fakeWindow({ activated: true });

  win.document.prerendering = true;
  assert.equal(createVisitGate(win).visited(), false);
});

test('the automation marker keeps the gate shut, scripted clicks included', () => {
  for (const win of [
    fakeWindow({ marker: true }),
    fakeWindow({ storage: { [AUTOMATION_KEY]: '1' } }),
    fakeWindow({ search: '?dev-channel=live&dev-automation=1' }),
    fakeWindow({ webdriver: true }),
    fakeWindow({ ua: 'Mozilla/5.0 HeadlessChrome/156' }),
  ]) {
    const gate = createVisitGate(win);
    let wrote = 0;

    gate.onVisit(() => wrote++);
    win.fire('pointerdown');
    win.fire('keydown');
    win.navigator.userActivation.hasBeenActive = true;
    win.fire('pointerdown');
    assert.equal(gate.visited(), false, JSON.stringify(gate.state()));
    assert.equal(wrote, 0);
    assert.ok(gate.state().automation);
  }
});

test('the address marker is kept for the tab, so a reload without it stays marked', () => {
  const win = fakeWindow({ search: '?dev-automation=1' });

  assert.equal(automationOf(win), 'address');
  assert.equal(win.store[AUTOMATION_KEY], '1');
  win.location.search = '';
  assert.equal(automationOf(win), 'session');
});

test('a zero marker is no marker', () => {
  assert.equal(automationOf(fakeWindow({ storage: { [AUTOMATION_KEY]: '0' } })), '');
  assert.equal(automationOf(fakeWindow({ search: '?dev-automation=0' })), '');
  assert.equal(automationOf(fakeWindow({ marker: false })), '');
});

test('a script-dispatched event and a still pointer are not presses', () => {
  assert.equal(isPress({ type: 'pointerdown', isTrusted: false }), false);
  assert.equal(isPress({ type: 'pointermove', isTrusted: true, movementX: 0, movementY: 0 }), false);
  assert.equal(isPress({ type: 'pointermove', isTrusted: true, movementX: 3, movementY: 0 }), true);
  assert.equal(isPress({ type: 'keydown', isTrusted: true }), true);

  const win = fakeWindow();
  const gate = createVisitGate(win);

  gate.onVisit(() => {});
  win.fire('pointerdown', { isTrusted: false });
  win.fire('pointermove', { movementX: 0, movementY: 0 });
  assert.equal(gate.visited(), false);
});

test('a cancelled wait is not run on the visit', () => {
  const win = fakeWindow();
  const gate = createVisitGate(win);
  let wrote = 0;
  const cancel = gate.onVisit(() => wrote++);

  cancel();
  win.fire('pointerdown');
  assert.equal(gate.visited(), true);
  assert.equal(wrote, 0);
});

// The four writes a workspace page made on load are each behind the gate where they are sent.
test('the workspace page sends prepare, presence, status/refresh and the seen PATCH only behind the gate', () => {
  const rail = read('components/WorkspaceRail.vue');
  const page = read('pages/WorkspaceDetail.vue');
  const method = (src, name) => {
    const at = src.indexOf(`\n    ${ name }(`) >= 0 ? src.indexOf(`\n    ${ name }(`) : src.indexOf(`\n    async ${ name }(`);

    assert.ok(at >= 0, name);

    return src.slice(at, src.indexOf('\n    },\n', at));
  };

  // prepare: ensureTunnel is called from the visit, and nowhere on the way in.
  assert.match(method(rail, 'load'), /pageVisit\(\)\.onVisit\(\(\) => this\.onVisited\(\)\)/);
  assert.doesNotMatch(method(rail, 'load'), /ensureTunnel/);
  assert.match(method(rail, 'onVisited'), /this\.ensureTunnel\(\)/);
  // status/refresh: GitHub is asked only once visited, and what was deferred is asked on the visit.
  assert.match(method(rail, 'refreshStatus'), /const github = asked && pageVisit\(\)\.visited\(\);/);
  assert.match(method(rail, 'onVisited'), /this\.refreshStatus\(true\)/);
  // the seen mark (the prefs PATCH) and the dev server's stop: only once visited.
  assert.match(method(rail, 'refreshEvidence'), /if \(pageVisit\(\)\.visited\(\)\) \{\s*markSeen\(this\.workspace\.name\);/);
  assert.match(method(rail, 'stopForStage'), /if \(!pageVisit\(\)\.visited\(\)\)/);
  // presence, and the start of a stopped workspace: only from the visit.
  assert.match(page, /this\.stopShowingWait = pageVisit\(\)\.onVisit\(\(\) => \{\s*if \(!this\.gone\) \{\s*showing\(\);/);
  assert.match(page, /this\.startWait = pageVisit\(\)\.onVisit\(\(\) => \{[\s\S]{0,200}setWorkspaceRunning\(this\.wsName, true/);
});

// The agent credential's on-load mint (credential.ts): never from an automated load, at once on a visit,
// and a forced mint (the panel opened by hand, Renew) is not held.
test('the agent credential is minted on load only behind the gate; a forced mint is not held', () => {
  const cred = read('credential.ts');
  const ensure = cred.slice(cred.indexOf('export async function ensureAgentCredential('), cred.indexOf('export async function readAgentCredential('));
  const gate = ensure.indexOf('if (!force && !pageVisit().visited()) {');

  assert.ok(gate > 0, 'the unforced path asks the gate');
  assert.ok(gate < ensure.indexOf('await mintToken()'), 'before anything is minted');
  assert.ok(gate < ensure.indexOf('writeKept(MINTED_KEY'), 'before the claim is written');
  assert.match(ensure, /mintOnVisit = pageVisit\(\)\.onVisit\(\(\) => \{\s*ensureAgentCredential\(\)\.catch/, 'and owed to the visit');
  assert.match(ensure, /return last\?\.userId \|\| '';/, 'the page goes on without it');
  assert.match(read('components/AgentPanel.vue'), /ensureAgentCredential\(\{ force: remint \}\)/, 'opening the panel by hand still mints');
});

test('an automated load owes no mint even when the drawer asks; a visit runs the one it owes', () => {
  // The gate the credential asks, run as the page runs it: marked, nothing; visited, the deferred call.
  const marked = fakeWindow({ marker: true });
  const gate = createVisitGate(marked);
  let minted = 0;

  if (!gate.visited()) {
    gate.onVisit(() => minted++);
  }
  marked.fire('pointerdown');
  assert.equal(minted, 0);

  const person = fakeWindow();
  const real = createVisitGate(person);

  if (!real.visited()) {
    real.onVisit(() => minted++);
  }
  person.fire('pointerdown');
  assert.equal(minted, 1);
});
