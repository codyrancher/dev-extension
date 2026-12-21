// events.ts run as a page runs it, its socket fed the hub's frames: one page stops watching a path and the next page
// watches it in the same navigation (a router push unmounts the one and mounts the other in one flush). Not a test
// file itself: tests/events-handover.test.mjs runs it in a child process, so the browser globals it installs stay out
// of the other tests, and prints what it saw.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const out = { steps: [], reads: [], errors: [] };
const alive = setInterval(() => {}, 1_000);
const sockets = [];

globalThis.window = { location: { protocol: 'https:', host: 'dashboard.test' } };
globalThis.document = { visibilityState: 'visible', hidden: false, addEventListener() {} };
globalThis.WebSocket = class {
  constructor(url) {
    this.url = url;
    this.sent = [];
    sockets.push(this);
    setTimeout(() => this.onopen?.(), 0);
  }

  send(text) {
    this.sent.push(text);
  }

  close() {}
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-handover-'));
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const write = (file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const pointed = (text, map) => Object.entries(map).reduce((t, [from, to]) => t.replace(new RegExp(`from '${ from.replace(/[./]/g, '\\$&') }'`, 'g'), `from '${ to }'`), text);

for (const file of ['call-counter.mjs', 'events-retry.mjs', 'dev-api/news.mjs', 'setup-hold.mjs']) {
  write(file, read(file));
}
// A read over HTTP is recorded: the hub's frames are what a page goes by while its socket is up.
const reads = "globalThis.rigReads = globalThis.rigReads || []; const recorded = (p) => { globalThis.rigReads.push(String(p)); return { machines: [{ id: 'm1', name: 'home', user: 'dev' }] }; };";

write('api.mjs', `${ reads }
export const DEV_API = '/dev-api';
export const devApiLoadUrl = (url) => url;
export const readRegistrarDoc = async() => recorded('/registrar');
export const readWorkspaceStatusDoc = async() => ({});
`);
// `rigSlow`, when set, holds each read until the rig lets it answer.
write('http.mjs', `${ reads }\nexport function devApi(p) { const v = recorded(p); return globalThis.rigSlow ? new Promise((r) => globalThis.rigSlow.push(() => r(v))) : Promise.resolve(v); }\n`);
write('page-calls.mjs', 'export const countPageCall = () => {}; export const notePageStream = () => {};\n');
write('ui-aggregator-stream.mjs', "export const uiAggStreamUrl = () => 'wss://dashboard.test/events'; export const uiAggStreamProbe = async() => ({ absent: false, status: 426, why: '' }); export const uiAggStreamGroupKnown = () => true; export const uiAggStreamGroupReady = async() => true;\n");
write('dev-log.mjs', 'export const note = () => {};\n');
write('admin-hold.mjs', `${ read('admin-hold.mjs') }\ntakeAdminAnswer(true);\n`);
write('events.ts', pointed(read('events.ts'), {
  './page-calls': './page-calls.mjs', './api': './api.mjs', './http': './http.mjs', './ui-aggregator-stream.mjs': './ui-aggregator-stream.mjs', './dev-log.mjs': './dev-log.mjs',
}));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const events = await import(pathToFileURL(path.join(dir, 'events.ts')).href);
const PATH = '/me/machines';
const DOC = { machines: [{ id: 'm1', name: 'home', user: 'dev' }] };
const subs = () => sockets[0]?.sent.map((s) => JSON.parse(s).sub).filter(Boolean) || [];

try {
  const readsNow = () => (globalThis.rigReads || []).length;
  // Something else the page watches the whole time, as the shell does: the socket stays up through the navigation.
  const stopOther = events.watch('/workspaces', () => {});
  const first = [];
  const stopFirst = events.watch(PATH, (d) => first.push(d));

  await wait(20);
  sockets[0].onmessage({ data: JSON.stringify({ t: PATH, r: 1, d: DOC }) });
  await wait(5);
  out.steps.push({ step: 'first page', heard: first.length, up: events.socketUp() });
  let reads = readsNow();
  let frames = subs().length;

  // The navigation: the page it leaves stops watching, the page it reaches starts, in one flush.
  const second = [];

  stopFirst();
  const stopSecond = events.watch(PATH, (d) => second.push(d));

  await wait(20);
  out.steps.push({
    step: 'next page', heard: second.map((d) => d?.machines?.[0]?.user || null), reads: (globalThis.rigReads || []).slice(reads), frames: subs().length - frames,
  });
  // A later push reaches it, as any.
  sockets[0].onmessage({ data: JSON.stringify({ t: PATH, r: 2, d: { machines: [{ ...DOC.machines[0], state: 'connected' }] } }) });
  await wait(5);
  out.steps.push({ step: 'a push', heard: second.length });

  // A path nobody watched yet: the hub sends it on the subscription, so nothing is read.
  reads = readsNow();
  frames = subs().length;
  const stopNew = events.watch('/me/machine-workspaces/proj-a', () => {});

  await wait(20);
  out.steps.push({ step: 'a new path', reads: readsNow() - reads, frames: subs().length - frames });

  // A second component watching it before its first frame: that frame is on its way, so nothing is read either.
  reads = readsNow();
  const stopNewAgain = events.watch('/me/machine-workspaces/proj-a', () => {});

  await wait(20);
  out.steps.push({ step: 'a second watcher', reads: readsNow() - reads });
  stopNewAgain();

  // Let go and asked again later, once the subscription without it went out: the hub hears it come back and sends it.
  stopSecond();
  await wait(20);
  reads = readsNow();
  frames = subs().length;
  const stopLater = events.watch(PATH, () => {});

  await wait(20);
  out.steps.push({ step: 'back later', reads: readsNow() - reads, frames: subs().length - frames, named: subs().at(-1).includes(PATH) });
  sockets[0].onmessage({ data: JSON.stringify({ t: PATH, r: 3, d: DOC }) });
  await wait(5);

  // A handover whose read is slower than the hub: the frame that came first is not undone by the read's older answer.
  globalThis.rigSlow = [];
  const third = [];

  stopLater();
  const stopThird = events.watch(PATH, (d) => third.push(d?.machines?.[0]?.state || 'read'));

  await wait(5);
  sockets[0].onmessage({ data: JSON.stringify({ t: PATH, r: 4, d: { machines: [{ ...DOC.machines[0], state: 'fresh' }] } }) });
  await wait(5);
  globalThis.rigSlow.splice(0).forEach((answer) => answer());
  await wait(5);
  out.steps.push({ step: 'a slow read', heard: third });
  globalThis.rigSlow = undefined;

  // The footer, which watches the machines on every page, remounted by the navigation as well as the page (the
  // verifier's "All up" on 0.3.10038): both let go and both watch again in one flush, and both hear one read.
  const userOf = (d) => d?.machines?.[0]?.user || null;
  const stopFooter = events.watch(PATH, () => {});

  await wait(5);
  reads = readsNow();
  frames = subs().length;
  const page = [];
  const footer = [];

  stopThird();
  stopFooter();
  const stopFooterAgain = events.watch(PATH, (d) => footer.push(userOf(d)));
  const stopPage = events.watch(PATH, (d) => page.push(userOf(d)));

  await wait(20);
  out.steps.push({
    step: 'a remounted footer', footer, page, reads: (globalThis.rigReads || []).slice(reads), frames: subs().length - frames,
  });

  // The footer alone remounted, the page still watching: what was last heard, with nothing read.
  reads = readsNow();
  const footerAlone = [];

  stopFooterAgain();
  const stopFooterAlone = events.watch(PATH, (d) => footerAlone.push(userOf(d)));

  await wait(20);
  out.steps.push({ step: 'the footer alone remounted', heard: footerAlone, reads: readsNow() - reads });
  stopFooterAlone();
  stopPage();
  stopNew();
  stopOther();
} catch (e) {
  out.errors.push(String(e?.stack || e));
}
out.reads = globalThis.rigReads || [];
clearInterval(alive);
fs.rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify(out));
process.exit(0);
