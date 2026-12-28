// events.ts as a page runs it, with each read held until the rig answers it, so a frame can overtake one. Not a test
// file itself: tests/events-late-read.test.mjs runs it in a child process, so the browser globals stay out of the others.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = { errors: [] };
const alive = setInterval(() => {}, 1_000);
const sockets = [];

globalThis.window = { location: { protocol: 'https:', host: 'dashboard.test' } };
globalThis.document = { visibilityState: 'visible', hidden: false, addEventListener() {} };
globalThis.rigReads = [];
globalThis.WebSocket = class {
  constructor() {
    sockets.push(this);
  }

  send() {}

  close() {}
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-late-read-'));
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const write = (file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};

for (const file of ['call-counter.mjs', 'events-retry.mjs', 'dev-api/news.mjs', 'setup-hold.mjs']) {
  write(file, read(file));
}
write('api.mjs', "export const DEV_API = '/dev-api'; export const devApiLoadUrl = (url) => url; export const readRegistrarDoc = async() => ({}); export const readWorkspaceStatusDoc = async() => ({});\n");
write('http.mjs', 'export const devApi = () => new Promise((answer) => globalThis.rigReads.push(answer));\n');
write('page-calls.mjs', 'export const countPageCall = () => {}; export const notePageStream = () => {};\n');
write('ui-aggregator-stream.mjs', "export const uiAggStreamUrl = () => 'wss://dashboard.test/events'; export const uiAggStreamProbe = async() => ({ absent: false, status: 426, why: '' }); export const uiAggStreamGroupKnown = () => true; export const uiAggStreamGroupReady = async() => true;\n");
write('dev-log.mjs', 'export const note = () => {};\n');
write('admin-hold.mjs', `${ read('admin-hold.mjs') }\ntakeAdminAnswer(true);\n`);
write('events.ts', ['./page-calls', './api', './http'].reduce((text, from) => text.replace(`from '${ from }'`, `from '${ from }.mjs'`), read('events.ts')));

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const answer = async(i, value) => {
  globalThis.rigReads[i]({ value });
  await settle();
};
const frame = async(value) => {
  sockets[0].onmessage({ data: JSON.stringify({ t: '/prefs/a', r: 1, d: { value } }) });
  await settle();
};
const events = await import(pathToFileURL(path.join(dir, 'events.ts')).href);

try {
  const heard = [];
  const since = () => heard.splice(0);

  // No socket yet, so the watch polls: read 0.
  events.watch('/prefs/a', (d) => heard.push(d.value));
  await settle();
  events.nudge('/prefs/a'); // read 1
  await answer(1, 'later');
  await answer(0, 'earlier');
  out.twoReads = since();

  // The socket comes up while a read is out, and its frame is first.
  events.nudge('/prefs/a'); // read 2
  sockets[0].onopen();
  await settle();
  await frame('pushed');
  await answer(2, 'before the push');
  out.overtaken = since();
  // The page that nudged has just changed something the frame may be from before: it is asked once more, read 3.
  out.askedAgain = globalThis.rigReads.length;
  await answer(3, 'after the change');
  out.after = since();
} catch (e) {
  out.errors.push(String(e?.stack || e));
}
clearInterval(alive);
fs.rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify(out));
process.exit(0);
