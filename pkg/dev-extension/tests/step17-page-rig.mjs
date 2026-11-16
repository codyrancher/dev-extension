// The page's readers of what a workspace is for, run the way Chrome runs them: workspace-identity.mjs,
// workspace-roles.mjs (the sidebar's groups), issue-table.js (My Work's and the tracker's workspace
// column), priority.ts (the queue's started issues) and issue-stage.mjs (a gone workspace's stage), fed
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

for (const file of ['workspace-identity.mjs', 'workspace-roles.mjs', 'issue-stage.mjs', 'my-work-standing.mjs', 'priority.ts']) {
  copy(file);
}
// issue-table.js imports CREATE_ROUTE from config/constants, which has never exported it: webpack binds a
// missing export to undefined (with a warning), node refuses to link it. Bound here as webpack binds it.
// Its one use, the create form for an issue with no workspace, is a branch My Work never takes: it shows
// Start workspace there instead.
copy('config/constants.ts', 'constants.ts', (t) => `${ t }\nexport const CREATE_ROUTE = undefined;\n`);
copy('issue-table.js', 'issue-table.mjs', (t) => t.replace("from './config/constants';", "from './constants.ts';"));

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
  const { identityOf } = await import(pathToFileURL(path.join(dir, 'workspace-identity.mjs')).href);
  const { roleOf } = await import(pathToFileURL(path.join(dir, 'workspace-roles.mjs')).href);
  const { issueWorkspaceName, issueWorkspaceLocation } = await import(pathToFileURL(path.join(dir, 'issue-table.mjs')).href);
  const { priorityQueue } = await import(pathToFileURL(path.join(dir, 'priority.ts')).href);
  const { issueStage } = await import(pathToFileURL(path.join(dir, 'issue-stage.mjs')).href);

  out.roles = Object.fromEntries(rows.map((row) => [row.name, roleOf(row)]));
  out.leased = Object.fromEntries(rows.map((row) => [row.name, identityOf(row).leased]));
  out.issueWorkspace = {
    'rancher/dashboard#19999':      issueWorkspaceName(rows, { number: 19999, repo: 'rancher/dashboard' }),
    'rancher/other#19999':          issueWorkspaceName(rows, { number: 19999, repo: 'rancher/other' }),
    'rancher/dashboard#18062':      issueWorkspaceName(rows, { number: 18062, repo: 'rancher/dashboard' }),
    'rancher/dashboard#5 location': issueWorkspaceLocation(rows, { number: 5, repo: 'rancher/dashboard' }).query,
  };
  const issue = (number, repo) => ({
    key: `${ repo }#${ number }`, number, repo, title: `#${ number }`, url: '', projectStatus: { name: 'In Progress' },
  });
  const queue = priorityQueue({
    work:       { issues: [issue(19999, 'rancher/dashboard'), issue(19999, 'rancher/other'), issue(18062, 'rancher/dashboard')] },
    statuses:   {},
    workspaces: rows,
    alerts:     [],
    botPrs:     [],
    botReviews: {},
  });

  out.startTheFix = queue.filter((item) => item.rule === 'issue-started').map((item) => item.key).sort();
  out.goneStage = issueStage({ number: 19999 }, { stages: { [LONG]: { stage: 'review', round: 2 } } });
  // A tick of the page's own clock in between, as Chrome would run one.
  await new Promise((resolve) => setTimeout(resolve, 5));
} catch (e) {
  out.errors.push(String(e?.stack || e).slice(0, 600));
}
fs.rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify(out));
clearInterval(alive);
