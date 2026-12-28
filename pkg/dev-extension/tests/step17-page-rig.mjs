// The page's readers of what a workspace is for, run the way Chrome runs them: workspace-identity.mjs,
// workspace-roles.mjs (the sidebar's groups), home/home-data.ts's workspaceOf (My Work's workspace for an
// issue) and issue-stage.mjs (a gone workspace's stage), fed
// the rows dev-api's /registrar frame carries since step 17. Not a test file itself:
// tests/refactor-step17.test.mjs runs it in a child process, so the browser globals it installs (a window,
// a document, Chrome's timers) stay out of the other tests, and prints what it saw as one JSON line.
//
// Why Chrome's timers: 0.3.798 broke every pull request view with a timer called as a method, which node
// allows and Chrome refuses (tests/step14-page-rig.mjs). None of these modules keeps a timer, and this
// holds them to it: any timer they call with the wrong `this` throws here as it would there.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const out = { errors: [] };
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
globalThis.window = { location: { protocol: 'https:', host: 'dashboard.test', pathname: '/dashboard/dev/c/_/my-work' } };
globalThis.document = { visibilityState: 'visible', addEventListener() {} };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step17-page-'));
const copy = (file, as = file, edit = (t) => t) => fs.writeFileSync(path.join(dir, as), edit(fs.readFileSync(path.join(PKG, file), 'utf8')));

for (const file of ['workspace-identity.mjs', 'workspace-roles.mjs', 'issue-stage.mjs', 'stage-derive.mjs', 'review-stage.mjs', 'review-pass.mjs', 'workspace-repos.mjs', 'format.mjs']) {
  copy(file);
}

/** A 37-character name: `lte-` in front would be 41, past a workspace name's 40, so dev-api made it plain. */
const LONG = 'issue-19999-the-sidebar-scrolls-sides';
/** What /registrar carries since step 17: each row with the identity its Installation's labels say. */
const rows = [
  { name: 'lte-pr-19838', app: 'lte-workspace', repo: 'rancher/dashboard', identity: { kind: 'review', pr: 19838, leased: true } },
  { name: 'lte-pr-222', app: 'lte-workspace', repo: 'rancher/dashboard', identity: { kind: 'review', pr: 222, leased: true } },
  { name: 'lte-pr-222-harvester-ui-extension', app: 'lte-workspace', repo: 'harvester/harvester-ui-extension', identity: { kind: 'review', pr: 222, leased: true } },
  { name: LONG, app: 'lte-workspace', repo: 'rancher/dashboard', identity: { kind: 'fix', issue: 19999, leased: true } },
  { name: 'lte-pr-7', app: 'lte-workspace', role: 'developer', repo: 'rancher/dashboard', identity: { kind: 'review', pr: 7, leased: true } },
  { name: 'lte-sure-12', app: 'lte-workspace', repo: 'rancher/dashboard', identity: { kind: 'bug', bug: 'SURE-12', leased: true } },
  { name: 'lte-e2e-experiment', app: 'lte-workspace', role: 'developer', repo: 'rancher/dashboard', identity: { kind: 'other', leased: true } },
  // From a dev-api before step 17: no identity on the row, so its name is read (TRANSITIONAL).
  { name: 'issue-18062', app: 'rancher-dev', repo: 'rancher/dashboard' },
];

try {
  const { identityOf, identityIs } = await import(pathToFileURL(path.join(dir, 'workspace-identity.mjs')).href);
  const { roleOf } = await import(pathToFileURL(path.join(dir, 'workspace-roles.mjs')).href);
  const { issueStage } = await import(pathToFileURL(path.join(dir, 'issue-stage.mjs')).href);

  out.roles = Object.fromEntries(rows.map((row) => [row.name, roleOf(row)]));
  out.leased = Object.fromEntries(rows.map((row) => [row.name, identityOf(row).leased]));
  const data = fs.readFileSync(path.join(PKG, 'home/home-data.ts'), 'utf8');
  const at = data.indexOf('export function workspaceOf(');
  const workspaceOf = new Function('home', 'homeRepo', 'found', 'identityOf', 'identityIs', `return ${ stripTypeScriptTypes(data.slice(at + 7, data.indexOf('\n}\n', at) + 2)) }`)({ workspaces: rows }, () => 'rancher/dashboard', new Map(), identityOf, identityIs);

  out.issueWorkspace = {
    'rancher/dashboard#19999': workspaceOf({ issue: 19999 }),
    'rancher/other#19999':     workspaceOf({ issue: 19999 }, 'rancher/other'),
    'rancher/dashboard#18062': workspaceOf({ issue: 18062 }),
    'rancher/dashboard#5':     workspaceOf({ issue: 5 }),
  };
  out.goneStage = issueStage({ number: 19999 }, { stages: { [LONG]: { stage: 'review', round: 2 } } });
  // A tick of the page's own clock in between, as Chrome would run one.
  await new Promise((resolve) => setTimeout(resolve, 5));
} catch (e) {
  out.errors.push(String(e?.stack || e).slice(0, 600));
}
fs.rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify(out));
clearInterval(alive);
