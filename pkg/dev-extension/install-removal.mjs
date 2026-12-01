// Removing Dev from a Rancher (P2's R25 to R29, A2): what the review sheet lists, the order the rows run in, the rule
// that keeps the workspace types when another extension still uses them, the typed confirmation, and where the
// removal's state lives while Dev's own namespaces are being deleted. The page runs it (install-remove.ts); this
// module holds the rules, so node tests pin them.
//
// Plain JavaScript, importing only plain modules.
import { NODE_ROOT, NODE_WORKSPACES } from './node-folders.mjs';

/** The UIPlugin annotation a removal's state is kept under: it outlasts dev-system until the last row (A2). */
export const REMOVAL_ANNOTATION = 'dev.rancher.io/removal';

/** The node annotation a removal that kept the folders leaves, for the next setup to say so (R34). */
export const FOLDERS_KEPT_ANNOTATION = 'dev.rancher.io/folders-kept';

/** The word typed to confirm (R29), compared trimmed and without case. */
export const REMOVAL_WORD = 'remove';

/** Where Dev keeps things on the node, under /var/lib/rancher, under the names this cluster uses (node-folders.mjs). */
export const removalNodeFolders = () => [`${ NODE_ROOT }/`, `${ NODE_WORKSPACES }/`];

/** The rows, in the order they run (R27): the APIService before any namespace, the release last. */
export const REMOVAL_ROWS = [
  { id: 'clouds', label: 'Cloud Ranchers', typicalMs: 300_000 },
  { id: 'workspaces', label: 'Workspaces and tools', typicalMs: 60_000 },
  { id: 'templates', label: 'Workspace templates', typicalMs: 20_000 },
  { id: 'apiservice', label: 'API registration', typicalMs: 10_000, running: 'Removed before any namespace, so nothing gets stuck deleting.' },
  { id: 'namespaces', label: 'Services and namespaces', typicalMs: 90_000 },
  { id: 'roles', label: 'Cluster-wide roles', typicalMs: 10_000 },
  { id: 'types', label: 'Workspace types', typicalMs: 10_000 },
  { id: 'folders', label: 'Folders on the node', typicalMs: 40_000, running: 'A short-lived pod deletes them, then is removed itself.' },
  { id: 'tokens', label: 'Rancher API tokens', typicalMs: 10_000 },
  { id: 'extension', label: 'The Workbench extension', typicalMs: 30_000 },
];

const plural = (n, one, many = `${ one }s`) => `${ n } ${ n === 1 ? one : many }`;
const listed = (xs) => (xs.length > 1 ? `${ xs.slice(0, -1).join(', ') } and ${ xs[xs.length - 1] }` : xs[0] || '');

/** Whether a Rancher API token is one Dev made: the agent's, a workspace's or a share's (their descriptions). */
export function removalTokenIsDev(token) {
  const d = String(token?.description || '');

  return d === 'Extension Studio agent terminal' || /^dev workspace [a-z0-9-]+$/.test(d) || /^share [a-z0-9-]+: fetches the workspace build/.test(d);
}

/**
 * Whether the workspace types (the Apps Plus CRDs) stay: they do while any App or AppInstance exists that is not
 * Dev's, because the Apps Plus extension shares them (R27). `devApps` are the names of the Apps Dev makes.
 */
export function removalKeepTypes({ apps = [], instances = [], devApps = [] }) {
  const ours = new Set(devApps);
  const foreignApps = apps.filter((a) => !ours.has(a?.metadata?.name));
  const foreignInstances = instances.filter((i) => {
    const app = i?.spec?.app || i?.metadata?.labels?.['dev.rancher.io/app'] || '';

    return !ours.has(app) && !i?.metadata?.labels?.['dev.rancher.io/workspace'];
  });

  return { keep: foreignApps.length + foreignInstances.length > 0, foreign: [...foreignApps, ...foreignInstances].map((x) => x?.metadata?.name).filter(Boolean) };
}

/**
 * The review sheet's groups (R25): what is removed, with counts read from the cluster, a group with nothing in it
 * left out. `facts`: { workspaces, previews, shares, unpushed: [{ name, what }], services, people, roles, tokens,
 * keepTypes, folderBytes }.
 */
export function removalGroups(facts = {}) {
  const f = facts;
  const groups = [];
  const work = [f.workspaces ? plural(f.workspaces, 'workspace') : '', f.previews ? plural(f.previews, 'preview') : '', f.shares ? plural(f.shares, 'share') : ''].filter(Boolean);

  if (work.length) {
    groups.push({ id: 'workspaces', title: listed(work), text: 'And the namespaces they run in.' });
  }
  if ((f.unpushed || []).length) {
    const n = f.unpushed.length;

    groups.push({
      id:    'unpushed',
      warn:  true,
      title: `${ plural(n, 'workspace has', 'workspaces have') } work that isn't on GitHub: ${ listed(f.unpushed.map((u) => `${ u.name } (${ u.what })`)) }.`,
      text:  'Push it first if you want to keep it.',
    });
  }
  // Each group only when something of it exists (`services`, `settings`, `apiService` and `types` read from the cluster;
  // a fact left out is taken to exist): after a setup the cluster refused, only the two namespaces do.
  const services = f.services ? REMOVAL_SERVICES.filter((s) => f.services.includes(s.name)).map((s) => s.words) : REMOVAL_SERVICES.map((s) => s.words);

  if (services.length) {
    const text = listed(services);

    groups.push({ id: 'services', title: services.length > 1 ? 'Workbench\'s services' : 'Workbench\'s service', text: `${ text[0].toUpperCase() }${ text.slice(1) }.` });
  } else if ((f.namespacesFound || []).length) {
    groups.push({ id: 'namespaces', title: plural(f.namespacesFound.length, 'namespace'), text: `${ listed(f.namespacesFound) }, with nothing of Workbench's running in them.` });
  }
  if (f.settings !== 0 || f.people) {
    groups.push({
      id: 'settings', title: 'Settings and saved connections', text: f.people ? `Workbench's settings, the My Work layout, and the tokens saved by ${ plural(f.people, 'person', 'people') }.` : 'Workbench\'s settings and the My Work layout.',
    });
  }
  const types = f.types === false ? '' : (f.keepTypes ? 'The workspace types are kept: the Apps Plus extension still uses them.' : 'The workspace types too.');
  const pieces = [f.apiService === false ? '' : 'the API registration', f.roles ? plural(f.roles, 'role') : ''].filter(Boolean);

  if (pieces.length || (types && !f.keepTypes)) {
    const said = listed(pieces);

    groups.push({
      id:    'cluster',
      title: 'Cluster-wide pieces',
      text:  [said ? `${ said[0].toUpperCase() }${ said.slice(1) }.` : '', pieces.length ? types : 'The workspace types.'].filter(Boolean).join(' '),
    });
  }
  if (f.tokens) {
    groups.push({ id: 'tokens', title: `${ plural(f.tokens, 'Rancher API token') } Workbench made`, text: 'For agents, workspaces and shares.' });
  }
  groups.push({
    id: 'extension', title: 'The Workbench extension', text: f.reinstall ? 'Kept: you are setting Workbench up again.' : 'Removed last. Workbench leaves the side menu after a reload.',
  });

  return groups;
}

/** Dev's services as the review names them, by the Deployment each is. */
export const REMOVAL_SERVICES = [
  { name: 'dev-api', words: 'Workbench\'s API' },
  { name: 'external-services-api', words: 'the external services API' },
  { name: 'ui-aggregator-api', words: 'the API that Rancher serves for Workbench' },
  { name: 'github-browser', words: 'the shared browser' },
  { name: 'agent', words: 'the agent pod' },
];

/** "18.4 GB". */
export function removalBytes(bytes) {
  const n = Number(bytes);

  return Number.isFinite(n) && n > 0 ? `${ (n / 1e9).toFixed(1) } GB` : '';
}

/** What stays, always listed (R26, R28). `clouds` are the cloud Ranchers left running by choice. */
export function removalStays({ repo = '', keepFolders = false, folderBytes = 0, clouds = [], cloudsChoice = '' } = {}) {
  const lines = [
    repo ? `The chart repository you added (${ repo }). Remove it on Rancher's Repositories page.` : 'The chart repository you added. Remove it on Rancher\'s Repositories page.',
    'Tokens you gave Workbench still work at GitHub and the others until you revoke them there.',
    'Forks, branches, pull requests and comments on GitHub.',
    'Images already downloaded to the node.',
  ];

  if (keepFolders) {
    lines.push(`The folders on the node${ folderBytes ? ` (${ removalBytes(folderBytes) })` : '' }. A later setup brings the conversations back.`);
  }
  if (clouds.length && cloudsChoice === 'leave') {
    lines.push(`The ${ plural(clouds.length, 'Rancher') } in AWS, as you chose: ${ listed(clouds.map((c) => c.name)) }. They keep costing money until you delete them in AWS.`);
  }

  return lines;
}

/**
 * What still stands between the person and pressing Remove Dev: '' when nothing does. The word, and a choice about
 * the cloud Ranchers when any exist.
 */
export function removalMissing({ typed = '', clouds = [], cloudsChoice = '' }) {
  const word = String(typed).trim().toLowerCase() === REMOVAL_WORD;
  const chosen = !clouds.length || ['delete', 'leave'].includes(cloudsChoice);

  if (!chosen) {
    return { what: 'clouds', hint: `Choose what happens to the ${ plural(clouds.length, 'Rancher') }, then type ${ REMOVAL_WORD }.` };
  }
  if (!word) {
    return { what: 'word', hint: `Type ${ REMOVAL_WORD } to confirm.` };
  }

  return { what: '', hint: '' };
}

/**
 * The rows this removal runs, from its choices: the cloud row only when Ranchers made from Dev exist, the folders
 * row kept or removed, and the extension kept when the removal is "Remove everything first" (R31, R33).
 */
export function removalRows({ clouds = 0, keepFolders = false, reinstall = false } = {}) {
  return REMOVAL_ROWS.filter((r) => r.id !== 'clouds' || clouds > 0).map((r) => ({
    ...r,
    keep: (r.id === 'folders' && keepFolders) || (r.id === 'extension' && reinstall),
  }));
}

/** The words a finished row says (2.3). */
export function removalDoneWords(row, facts = {}) {
  if (row.keep) {
    return row.id === 'extension' ? 'Kept · you are reinstalling' : 'Kept, as you chose';
  }
  if (row.id === 'clouds' && facts.cloudsChoice === 'leave') {
    return 'Left running, as you chose';
  }
  if (row.id === 'types' && facts.keepTypes) {
    return 'Kept · Apps Plus still uses them';
  }
  const counts = {
    clouds:     facts.clouds ? plural(facts.clouds, 'Rancher') : '',
    workspaces: [facts.workspaces ? plural(facts.workspaces, 'workspace') : '', facts.previews ? plural(facts.previews, 'preview') : '', facts.shares ? plural(facts.shares, 'share') : ''].filter(Boolean).join(', '),
    namespaces: (facts.namespaces || []).join(', '),
    folders:    removalBytes(facts.folderBytes),
    tokens:     facts.tokens ? plural(facts.tokens, 'token') : '',
  }[row.id];

  return counts ? `Removed · ${ counts }` : 'Removed';
}

/** The removal's state as kept in the UIPlugin annotation, or null when there is none or it is not one. */
export function removalStateOf(plugin) {
  const text = plugin?.metadata?.annotations?.[REMOVAL_ANNOTATION];

  if (!text) {
    return null;
  }
  try {
    const s = JSON.parse(text);

    return s && typeof s === 'object' && s.startedAt ? s : null;
  } catch {
    return null;
  }
}

/** A removal that started more than this long ago with no row moving is one a closed tab left (1.7). */
export const REMOVAL_STALE_MS = 10 * 60_000;

/** The heading and lines of the end screen (2.5). */
export function removalEnd({
  tookMs = 0, reinstall = false, stays = [], from = '',
} = {}) {
  const took = Math.max(1, Math.round(tookMs / 1000));
  const when = took < 60 ? `${ took } s` : `${ Math.floor(took / 60) } min${ took % 60 ? ` ${ took % 60 } s` : '' }`;

  return reinstall ? {
    title: from === 'failed' ? 'What setup created is removed.' : 'Everything from the earlier setup is removed.', text: `Removed in ${ when }. Set Workbench up again when you are ready.`, stays, face: 'Set up Workbench',
  } : {
    title: 'Workbench is removed from this Rancher.', text: `Removed in ${ when }. Reload to take Workbench out of the side menu.`, stays, face: 'Reload',
  };
}

/** The folders-kept record for the node annotation: counted at removal, read by the next setup's consent card. */
export function removalFoldersRecord({ conversations = 0, bytes = 0, at = '' } = {}) {
  return JSON.stringify({ conversations: Number(conversations) || 0, bytes: Number(bytes) || 0, at });
}

/** The node annotation's record, or null. */
export function removalFoldersOf(node) {
  const text = node?.metadata?.annotations?.[FOLDERS_KEPT_ANNOTATION];

  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The cleanup pod's command: deletes Dev's folders under /var/lib/rancher, then prints how many bytes it freed. Only
 * the two folders Dev made, never their parent.
 */
export function removalCleanupScript() {
  return [
    'set -e',
    `before=$(du -sb ${ removalNodeFolders().map((p) => `/host${ p }`).join(' ') } 2>/dev/null | awk '{s+=$1} END {print s+0}')`,
    ...removalNodeFolders().map((p) => `rm -rf /host${ p }`),
    'echo "freed ${before}"',
  ].join('\n');
}
