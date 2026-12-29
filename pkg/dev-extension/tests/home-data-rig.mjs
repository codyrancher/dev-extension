// My Work's stores (home/home-data.ts, home/next-up-data.ts) run as they are, over Vue's own reactivity: only what
// reaches the network is replaced, by `it`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'home-data-'));
let loads = 0;

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/** What a pure module it imports is read from: the package's own file. */
const REAL = [
  'read-pacing.mjs', 'conversation-person.mjs', 'me-record.mjs', 'workspace-identity.mjs', 'my-work-standing.mjs', 'store-scope.mjs', 'next-up.mjs', 'next-up-since.mjs', 'task-done-follow.mjs', 'stage-derive.mjs', 'stage-facts.mjs', 'merged-prs.mjs', 'workspace-repos.mjs',
];

/** A fresh copy of `file`, `it` handed to the module `rest` that every import but Vue and REAL comes from. */
async function storeRig(file, it, rest) {
  const n = ++loads;
  const vue = await import('vue');

  // After Vue, which takes any `document` it finds for a browser's.
  globalThis.document ||= { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  globalThis.window ||= Object.assign(new EventTarget(), { location: { search: '' } });
  globalThis[`homeDataRig${ n }`] = it;
  const sub = path.join(dir, `n${ n }`);

  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, 'rest.mjs'), `const it = globalThis.homeDataRig${ n };\nconst none = () => () => {};\n${ rest }`);
  const wired = fs.readFileSync(path.join(PKG, file), 'utf8').replace(/from '([^']+)';/g, (all, from) => {
    if (from === 'vue') {
      return `from ${ JSON.stringify(import.meta.resolve('vue')) };`;
    }
    const at = path.join(PKG, path.dirname(file), from);

    return REAL.includes(path.basename(from)) ? `from ${ JSON.stringify(pathToFileURL(at).href) };` : 'from \'./rest.mjs\';';
  });

  fs.writeFileSync(path.join(sub, 'store.ts'), wired);

  return { it, vue, ...await import(pathToFileURL(path.join(sub, 'store.ts')).href) };
}

/**
 * home/home-data.ts: `it` holds what the reads answer (`apps`, `list`, `prefs`), what was asked (`asked`), and what each
 * push hands over (`push.prefs`, `push.setup`).
 */
export async function homeDataRig(over = {}) {
  const { reactive } = await import('vue');
  const it = {
    meNow: reactive({ record: null }), list: [], apps: [], prefs: {}, asked: [], push: {}, admin: true, ...over,
  };

  return storeRig('home/home-data.ts', it, `
const push = (name) => (take) => { it.push[name] = take; return () => { delete it.push[name]; }; };
export const readMyWorkQueue = async() => ({ standing: null, work: null });
export const refreshMyWorkQueue = async() => ({ standing: null, work: null });
export const watchMyWorkQueue = push('queue');
export const issuesByNumberRead = async(repo, numbers) => { it.asked.push(\`issues \${ repo } \${ numbers.join(',') }\`); return { issues: numbers.map((number) => ({ repo, number })), unreadable: 0 }; };
export const listAllWorkspaces = async() => it.list;
export const takeRegistrar = (doc) => doc.workspaces;
export const meNow = it.meNow;
export const readMe = async() => it.meNow.record;
export const watch = none;
export const listApps = async() => it.apps;
export const readPrefs = async() => it.prefs;
export const onPrefs = push('prefs');
export const DEFAULT_APP = 'lte-workspace';
export const DEFAULT_REPO = 'example/first';
export const dependabotData = async() => ({ groups: [], prs: [] });
export const dependabotReviews = async() => ({});
export const refreshDependabotReview = async(r) => r;
export const listConversations = async() => [];
export const jiraQueue = async() => null;
export const watchJiraQueue = none;
export const watchSetupStatus = push('setup');
export const whenAdminKnown = async() => it.admin;
`);
}

/**
 * home/next-up-data.ts: `it.statusDoc` is dev-api's document as it lands, `it.statuses` what a status read answers
 * (`it.reads` counts them), and `it.pr(path)` answers a pull request's context.
 */
export async function nextUpDataRig(over = {}) {
  const { reactive } = await import('vue');
  const it = {
    statusDoc: reactive({ at: 0, failed: false }), statuses: {}, reads: 0, pr: async() => null, home: reactive({ workspaces: [], workspacesLoaded: true, prefs: {}, jira: {} }), modalStack: reactive({ pages: 0 }), ...over,
  };

  return storeRig('home/next-up-data.ts', it, `
export const onConversations = none;
export const workspaceStatuses = async() => { it.reads++; return it.statuses; };
export const statusDoc = it.statusDoc;
export const ciVerdict = async() => null;
export const approvalsOf = async() => null;
export const devApi = (path) => it.pr(path);
export const topReviewers = async() => [];
export const home = it.home;
export const readJira = async() => {};
export const liveJira = none;
export const REFRESH_MS = 30000;
export const duty = { on: false };
export const readPrefs = async() => ({});
export const modalStack = it.modalStack;
export const TASK_DONE_EVENT = 'dev:task-done';
`);
}
