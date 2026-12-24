// The page's pull request, run for real the way Chrome runs it: events.ts' socket and watch, github-store.ts,
// pr-frames.mjs, the prFrames wiring exactly as reviews.ts writes it, and workspace-rail.ts' column - fed the
// frames dev-api's hub sends (`{ t, r, d }`, the shapes 0.3.798's live check captured). Not a test file
// itself: tests/refactor-step14.test.mjs runs it in a child process, so the browser globals it installs (a
// window, a document, a WebSocket) and its timers stay out of the other tests, and prints what it saw.
//
// Why Chrome's timers: setTimeout and clearTimeout there throw "Illegal invocation" when called with
// `this` bound to anything but the window, and node's do not. 0.3.798's pr-frames called them as methods
// of an object (`timers.clear(...)`), so on every page `hold` threw after subscribing and every read
// rejected, while each node test passed. Here every timer is the browser's kind, and unref'd, so the child
// exits when the checks are done.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const REPO = 'rancher/dashboard';
const N = 60;
const out = { steps: [], errors: [] };

// The rig's own life: a real interval, so the unref'd timers below do not let node exit mid-check.
const alive = setInterval(() => {}, 1_000);

for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']) {
  const real = globalThis[name];

  globalThis[name] = function chromeTimer(...args) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError(`Failed to execute '${ name }' on 'Window': Illegal invocation`);
    }
    const handle = real(...args);

    handle?.unref?.();

    return handle;
  };
}
const sockets = [];

globalThis.window = { location: { protocol: 'https:', host: 'dashboard.test' } };
globalThis.document = { visibilityState: 'visible', addEventListener() {} };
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
globalThis.rig = { reads: [] };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step14-page-'));
const copy = (file) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.copyFileSync(path.join(PKG, file), path.join(dir, file));
};
const write = (file, text) => fs.writeFileSync(path.join(dir, file), text);
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
/** A page module with its imports pointed at the copies and stubs here. */
const pointed = (text, map) => Object.entries(map).reduce((t, [from, to]) => t.replace(new RegExp(`from '${ from.replace(/[./]/g, '\\$&') }'`, 'g'), `from '${ to }'`), text);

for (const file of ['call-counter.mjs', 'events-retry.mjs', 'versioned-store.mjs', 'pr-frames.mjs', 'dev-api/news.mjs', 'read-pacing.mjs', 'pr-body.mjs', 'time-format.mjs', 'chat-state.mjs', 'chat-dialog.mjs', 'agent-clis.mjs', 'chat-format.mjs', 'agy-state.mjs', 'agy-listing.mjs', 'rail-titles.mjs', 'review-prompt.mjs', 'jira-steps.mjs']) {
  copy(file);
}
// Every HTTP read the page would make is recorded and refused: the frames must be enough.
write('api.mjs', `
export const clusterBase = () => '/k8s/clusters/local';
export const DEV_API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
export const devApiLoadUrl = (url) => url;
export async function devFetch(url) { globalThis.rig.reads.push(String(url)); throw Object.assign(new Error('no HTTP in this rig'), { status: 599 }); }
export const readRegistrarDoc = async() => ({ rev: 1, workspaces: [] });
export const readWorkspaceStatusDoc = async() => ({});
export const workspaceMediaListUrl = (w) => '/media/' + w;
export const workspaceMediaFileUrl = (w, f) => '/media/' + w + '/' + f;
`);
write('page-calls.mjs', 'export const countPageCall = () => {}; export const notePageStream = () => {}; export const setPrFramesProbe = () => {};\n');
write('ui-aggregator-stream.mjs', "export const uiAggStreamUrl = () => 'wss://dashboard.test/events'; export const uiAggStreamProbe = async() => ({ absent: false, status: 426, why: '' }); export const uiAggStreamGroupKnown = () => true; export const uiAggStreamGroupReady = async() => true;\n");
write('dev-log.mjs', 'export const note = () => {};\n');
write('admin-hold.mjs', `${ read('admin-hold.mjs') }\n// An administrator's page: the shell has answered.\ntakeAdminAnswer(true);\n`);
write('setup-hold.mjs', read('setup-hold.mjs'));
write('vue.mjs', `export { reactive } from '${ pathToFileURL(path.join(PKG, '..', '..', 'node_modules', '@vue', 'reactivity', 'index.js')).href }';\n`);
write('http.mjs', `
export async function devApi(path) { globalThis.rig.reads.push(String(path)); throw Object.assign(new Error('no HTTP in this rig'), { status: 599 }); }
export const devApiUrl = (p) => p;
`);
write('events.ts', pointed(read('events.ts'), { './page-calls': './page-calls.mjs', './api': './api.mjs', './http': './http.mjs' }));
write('github-store.ts', pointed(read('github-store.ts'), { vue: './vue.mjs', './http': './http.mjs', './events': './events.ts' }));

// reviews.ts' prFrames wiring, as it is written there: the deps it passes and prDetail and holdPr.
const reviews = read('reviews.ts');
const wiring = reviews.slice(reviews.indexOf('const prFrames = prFramesFor({'), reviews.indexOf('\n}\n', reviews.indexOf('export function holdPr(')) + 3);
const probe = reviews.slice(reviews.indexOf('setPrFramesProbe('), reviews.indexOf('\n', reviews.indexOf('setPrFramesProbe(')) + 1);

write('reviews.ts', `
import { watch, socketUp } from './events.ts';
import { watchGithubItem, readGithubItem } from './github-store.ts';
import { prFramesFor } from './pr-frames.mjs';
import { setPrFramesProbe } from './page-calls.mjs';
export const DEFAULT_REPO = 'rancher/dashboard';
async function api(path: string) { globalThis.rig.reads.push(path); throw new Error('no HTTP in this rig'); }
async function githubLogin() { return 'me'; }
${ stripTypeScriptTypes(wiring) }
${ probe }
export async function ciFailures(n: number, repo: string) { globalThis.rig.reads.push('/my-work/pr/' + repo + '/' + n + '/ci'); return { checks: [] }; }
export async function prReviews(n: number, repo: string) { globalThis.rig.reads.push('/repos/' + repo + '/pulls/' + n + '/reviews'); return []; }
export const githubBrowserSession = async() => ({ signedIn: true, reachable: true, detail: '' });
export const submitReview = async() => ({ url: '', posted: 0, moved: [] });
export const commitsDiff = async() => ({ files: [] });
export const ghAssetUrl = (u: string) => u;
export const ghAssetKind = async() => '';
export const artifactUrl = (n: number, p: string) => '/artifact/' + p;
export const devApiUrl = (p: string) => p;
export { prFrames };
`);
write('github.mjs', 'export const issueBody = async() => null;\n');
write('workspace-tools.mjs', "export async function readInWorkspace() { throw new Error('no exec in this rig'); }\n");
write('diff.mjs', `
export const parseHunks = () => [];
export const highlightRows = (rows) => rows;
export const highlightLines = (lines) => lines;
export const hl = (t) => t;
export const renderMd = (t) => String(t || '');
export const escapeHtml = (t) => String(t || '');
`);
write('conversations.mjs', 'export const latestAgentReport = async() => null;\n');
write('workspace-status.mjs', "export const isBot = (who) => /\\[bot\\]$/.test(String(who || '')); export const repoOf = () => 'rancher/dashboard'; export const STAGE_LABELS = { agent: 'Agent review', findings: 'Your pass', submitted: 'Submitted', response: 'Developer responded', approved: 'Approved' };\n");
write('artifact-kind.mjs', "export const artifactKind = () => 'file';\n");
write('jira.mjs', "export const jiraDetail = async() => null; export const jiraProposal = async() => null; export function jiraBase() { return 'https://jira.test'; }\n");
// The tallies the rail counts its titles and its Pull request link with, as the pull request view does.
write('review-findings.ts', pointed(read('review-findings.ts'), { './reviews': './reviews.ts', './review-anchors.mjs': pathToFileURL(path.join(PKG, 'review-anchors.mjs')).href, './review-post.mjs': pathToFileURL(path.join(PKG, 'review-post.mjs')).href }));
write('workspace-rail.ts', pointed(read('workspace-rail.ts'), {
  './review-findings': './review-findings.ts',
  './components/pr/pr-view.mjs': pathToFileURL(path.join(PKG, 'components', 'pr', 'pr-view.mjs')).href,
  './reviews': './reviews.ts', './http': './reviews.ts', './github': './github.mjs', './workspace-tools': './workspace-tools.mjs', './components/pr/diff': './diff.mjs', './conversations': './conversations.mjs',
  './api': './api.mjs', './workspace-status': './workspace-status.mjs', './artifact-kind': './artifact-kind.mjs', './jira': './jira.mjs',
}));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const events = await import(pathToFileURL(path.join(dir, 'events.ts')).href);
const page = await import(pathToFileURL(path.join(dir, 'reviews.ts')).href);
const rail = await import(pathToFileURL(path.join(dir, 'workspace-rail.ts')).href);

/** What the hub sends: `{ t, r, d }`, d being the path's own answer. */
const frame = (t, r, d) => sockets[0].onmessage({ data: JSON.stringify({ t, r, d }) });
const reviewPath = `/my-work/pr/${ REPO }/${ N }/review`;
const itemPath = `/github/items/${ REPO }/${ N }`;
const doc = (rev, comments) => ({
  repo: REPO, number: N, home: comments.length ? 'keyed' : 'none', comments, replyDrafts: [], run: null, submit: { pending: null, last: null }, rev,
});
const finding = (id, body) => ({
  id, pr: N, path: '', line: null, start_line: null, side: 'RIGHT', body, status: 'pending', author: 'step14-check', attachments: [], level: 'pr', created_at: '2026-11-15T12:00:00.000Z', updated_at: '2026-11-15T12:00:00.000Z', submitted_at: null,
});
const item = {
  key: `${ REPO }#${ N }`, repo: REPO, number: N, kind: 'pr', rev: 7, gen: 'g1', checkedAt: '2026-11-15T12:00:00Z', changedAt: '2026-11-15T11:00:00Z', error: '',
  detail: {
    meta: {
      number: N, repo: REPO, title: 'Merged long ago', author: 'someone', state: 'merged', merged: true, headSha: 'abc', ci: { failing: 0, pending: 0, total: 0 },
    },
    commits: [],
    files: [],
    reviewComments: [],
    discussion: [],
    reviews: [],
  },
};
const status = {
  kind: 'review', pr: N, stage: 'approved', agent: 'none', links: [],
};
const findingsOf = (sections) => sections.find((s) => s.id === 'findings')?.title || 'none';

try {
  // The socket is up before the rail asks, as on a page that has been open a moment.
  const stopRegistrar = events.watch('/registrar', () => {});

  await wait(20);
  out.steps.push({ step: 'socket', up: events.socketUp(), sockets: sockets.length });
  // The rail: it follows its pull request (holdPrFrames), and reads its column for "Your pass".
  const heard = [];
  let held = null;

  try {
    held = page.holdPr(REPO, N, (d, why) => heard.push([why, d.localComments.length]));
  } catch (e) {
    out.errors.push(`holdPr: ${ e.message }`);
  }
  const gathering = rail.gatherEvidence(`lte-pr-${ N }`, status, 'findings');

  await wait(20);
  frame(reviewPath, 1, doc(0, []));
  frame(itemPath, 1, item);
  const first = await Promise.race([gathering, wait(6_000).then(() => null)]);

  out.steps.push({ step: 'column at load', findings: first ? findingsOf(first) : 'the read did not finish', heard: heard.slice() });
  // A finding filed: one push of the review document.
  frame(reviewPath, 2, doc(1763200000000000, [finding(1, 'step14 finding')]));
  await wait(20);
  const pushed = heard.at(-1);
  const recomposed = pushed ? await rail.recomposeEvidence(`lte-pr-${ N }`, status, 'findings', await page.prDetail(N, REPO)) : null;
  const again = await Promise.race([rail.gatherEvidence(`lte-pr-${ N }`, status, 'findings'), wait(6_000).then(() => null)]);

  out.steps.push({
    step: 'after the push', heard: heard.slice(), recomposed: recomposed ? findingsOf(recomposed) : 'none', column: again ? findingsOf(again) : 'the read did not finish',
  });
  out.probe = page.prFrames.report();
  out.reads = globalThis.rig.reads.filter((p) => /\/github\/items\/|\/my-work\/pr\//.test(p));
  out.subscribed = sockets[0]?.sent.map((s) => JSON.parse(s).sub);
  held?.();
  stopRegistrar();
} catch (e) {
  out.errors.push(`${ e.message }`);
}
process.stdout.write(`${ JSON.stringify(out) }\n`);
clearInterval.call(undefined, alive);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
