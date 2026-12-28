// The guided-tour player (tour-play.ts) and its write guard (tour-guard.ts) run for real in a DOM: jsdom for the page,
// the dashboard's router a stand-in that records where it was sent, the network a stand-in that records what reached
// it. Not a test file itself: tests/tour-play.test.mjs imports it. The player's waits give up after RIG_FIND_MS here
// rather than eight seconds, so a test of a step that gives up takes a moment.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export const RIG_FIND_MS = 1500;
export const START = '/dev/c/_/my-work';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: `https://dashboard.test/dashboard${ START }`, pretendToBeVisual: true });
const win = dom.window;

// What every element the page draws reports in a browser: a box, so the player counts it as on the page
win.Element.prototype.getClientRects = function() {
  return this.isConnected ? [{ x: 0, y: 0, width: 10, height: 10 }] : [];
};
for (const name of ['window', 'document', 'Element', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'ProgressEvent', 'Storage',
  'XMLHttpRequest', 'localStorage', 'sessionStorage', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'CSS']) {
  if (name === 'window') {
    globalThis.window = win;
  } else if (win[name] !== undefined) {
    globalThis[name] = typeof win[name] === 'function' && /^[a-z]/.test(name) ? win[name].bind(win) : win[name];
  }
}

/** What reached the network: `{ method, url, body }`, each request the guard let out. */
export const sent = [];

win.fetch = async(input, init = {}) => {
  sent.push({ method: String(init.method || 'GET').toUpperCase(), url: String(input), body: init.body || '' });

  return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
};

/** Where the dashboard's router was sent, in order, and where it is now. */
export const router = {
  pushes:       [],
  currentRoute: { value: { fullPath: START } },
  push(to) {
    this.pushes.push(to);
    this.currentRoute.value.fullPath = to;

    return Promise.resolve();
  },
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tour-page-'));
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const write = (file, text) => fs.writeFileSync(path.join(dir, file), text);
const pointed = (text, map) => Object.entries(map).reduce((t, [from, to]) => {
  const re = new RegExp(`from '${ from.replace(/[./]/g, '\\$&') }'`, 'g');

  if (!re.test(t)) {
    throw new Error(`tour-page-rig: no import of ${ from } to point at ${ to }`);
  }

  return t.replace(re, `from '${ to }'`);
}, text);

for (const file of ['tour-format.mjs', 'tour-place.mjs', 'tour-writes.mjs', 'whats-new.mjs', 'tour-guard.ts']) {
  write(file, read(file));
}
const step = read('tour-step.mjs');

if (!step.includes('export const TOUR_FIND_MS = 8000;')) {
  throw new Error('tour-page-rig: TOUR_FIND_MS is not where the rig shortens it');
}
write('tour-step.mjs', step.replace('export const TOUR_FIND_MS = 8000;', `export const TOUR_FIND_MS = ${ RIG_FIND_MS };`));
write('vue.mjs', `export { reactive } from '${ pathToFileURL(path.join(PKG, '..', '..', 'node_modules', '@vue', 'reactivity', 'index.js')).href }';
export const createApp = () => ({ mount() {} });
`);
write('dashboard-app.mjs', 'export const dashboardApp = () => ({ config: { globalProperties: { $router: globalThis.tourRig.router } } });\nexport const adoptDashboardContext = () => {};\n');
write('http.mjs', 'export const devApi = async() => [];\n');
// A person's played tours are in their preferences (P4.8), which prefs.ts sends a moment after it is asked: the test's
// `tourRig.prefs` is what is stored, and `tourRig.me` who the person is (nobody's agent, unless a test says).
write('me-record.mjs', read('me-record.mjs'));
write('api.mjs', 'export const meNow = { known: true };\nexport const readMe = async() => globalThis.tourRig.me;\n');
write('prefs.mjs', `export const readPrefs = async() => globalThis.tourRig.prefs;
export const patchPrefs = async(ops) => {
  await null;

  return window.fetch('/k8s/clusters/local/apis/ui.dev-extension.internal/v1alpha1/namespaces/dev-system/devapis/prefs/proxy/me', { method: 'PATCH', body: JSON.stringify({ ops }) });
};
`);
write('channel.mjs', "export const CHANNEL = 'stable';\n");
write('player.mjs', 'export default {};\n');
write('tour-play.ts', pointed(read('tour-play.ts'), {
  vue: './vue.mjs', './dashboard-app': './dashboard-app.mjs', './http': './http.mjs', './api': './api.mjs', './prefs': './prefs.mjs', './channel': './channel.mjs', './tour-guard': './tour-guard.ts', './components/tour/TourPlayer.vue': './player.mjs',
}));
globalThis.tourRig = { router, prefs: {}, me: { owner: 'local---u-dana', agentPod: '' } };

/** The player, as the page loads it; and the guard, the same module it uses. */
export const player = await import(pathToFileURL(path.join(dir, 'tour-play.ts')).href);
export const guard = await import(pathToFileURL(path.join(dir, 'tour-guard.ts')).href);

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until `fn` is true, up to `ms`; false when it never was. */
export async function until(fn, ms = 5000) {
  const end = Date.now() + ms;

  while (Date.now() < end) {
    if (fn()) {
      return true;
    }
    await pause(20);
  }

  return !!fn();
}

/** The page's body drawn anew: `html`, the router back on the start page, nothing recorded. */
export function page(html = '') {
  document.body.innerHTML = html;
  router.pushes.length = 0;
  router.currentRoute.value.fullPath = START;
  sent.length = 0;
}

/** The rig's DOM closed, its timers with it, once the tests are done. */
export function closeRig() {
  player.stopTour();
  win.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
