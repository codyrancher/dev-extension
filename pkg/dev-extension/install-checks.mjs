// The checks the consent card runs before it offers setup (P2's R9, R17): read-only, as the administrator, through
// Rancher's API. Each has a stable id, runs again on Check again, and has a preview (`?setup-gate=checks-<id>`) so
// every sentence can be reviewed without breaking a cluster.
//
// A check line is `{ id, state, text, fix, quote, blocks }`: `state` is `running`, `ok`, `warn`, `error` or `info`;
// `blocks` is true when it keeps setup from starting. The reads are the page's (install-checks.ts); this module only
// turns what was read into lines, so node tests pin every sentence.
//
// Plain JavaScript with no imports.

/**
 * What a node needs, and what it works well with. Measured on P2's test Rancher (Rancher v2.15.3 in Docker on a
 * t3.xlarge, 2026-11-28): before Dev the node used 2.6 GiB of memory and 10 GB of disk; after setup 3.9 GiB and 17 GB
 * (Dev's images are 1.5 GB of it). A workspace's dev server adds up to 12 GiB at its limit, so 8 GiB leaves room for
 * Rancher, Dev and one small workspace, and 16 GiB for two at once.
 */
export const INSTALL_SIZE = {
  floor:       { cpu: 2, memGiB: 8, diskGiB: 30 },
  recommended: { cpu: 4, memGiB: 16, diskGiB: 60 },
};

/**
 * The time and the download a cold node takes, from Set up Dev to "Dev is installed.", and the bytes its images pulled.
 * Measured on P2's cold test Ranchers (Rancher v2.15.3 in Docker on a t3.xlarge in us-west-2, no images cached,
 * 2026-11-28): ready 33.3 s (p2-cold) and 31.9 s (p2-reader) after Set up Dev; 1.51 GB pulled (node:24 410 MB, then
 * the shared browser's 1.10 GB, which Dev does not wait for). The 0.3.900 baseline once took 67 s, waiting on the
 * aggregated API.
 */
export const INSTALL_MEASURED = { seconds: 35, gigabytes: 1.5 };

/** "40 seconds", "2 minutes": the measured time as the card says it. */
export function installMeasuredWords(measured = INSTALL_MEASURED) {
  const s = Number(measured.seconds) || 60;

  return s < 90 ? `${ Math.round(s / 5) * 5 } seconds` : `${ Math.round(s / 60) } minutes`;
}

/** The architectures every image setup pulls is built for (node:24 and linuxserver/chromium). */
export const INSTALL_ARCHES = ['amd64', 'arm64'];

/** How long the whole set of checks may take before one that has not answered fails as "couldn't check". */
export const INSTALL_CHECK_TIMEOUT_MS = 10_000;

const GiB = 1024 ** 3;

/** A Kubernetes quantity ("16194592Ki", "4", "3800m") as a number of bytes or cores. */
export function installQuantity(value) {
  const m = /^([0-9.]+)\s*([A-Za-z]*)$/.exec(String(value ?? '').trim());

  if (!m) {
    return 0;
  }
  const n = Number(m[1]);
  const unit = {
    '': 1, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12, Ki: 1024, Mi: 1024 ** 2, Gi: GiB, Ti: 1024 ** 4,
  }[m[2]];

  return unit === undefined ? 0 : n * unit;
}

/**
 * A node's size as a person names it: CPUs, memory in GiB rounded up (a node's capacity is a little under what it
 * was sold as, after the kernel's share, so 15.4 is the 16 GiB machine it is), and free disk in GiB rounded down.
 */
export function installNodeSize(node, summary) {
  const capacity = node?.status?.capacity || {};
  const cpu = Math.round(installQuantity(capacity.cpu));
  // Compared with the floor and the recommendation: the capacity, so an 8 GiB node is not short of 8 GiB.
  const memGiB = Math.ceil(installQuantity(capacity.memory) / GiB - 0.05);
  // Said to the person: what Rancher's own home page shows for the node (allocatable memory, rounded as its formatSi
  // rounds), so the two screens do not disagree ("16 GiB" here beside Rancher's "15 GiB" stopped a cold reader).
  const memShown = installRancherGiB(installQuantity((node?.status?.allocatable || {}).memory || capacity.memory));
  const available = Number(summary?.node?.fs?.availableBytes);
  const diskGiB = Number.isFinite(available) ? Math.floor(available / GiB) : null;

  return {
    cpu, memGiB, memShown, diskGiB,
  };
}

/** Bytes in GiB as Rancher's formatSi writes them: two decimals under 10, whole numbers from 10. */
export function installRancherGiB(bytes) {
  const v = Number(bytes) / GiB;

  return v < 10 ? Math.round(v * 100) / 100 : Math.round(v);
}

const plural = (n, one, many = `${ one }s`) => `${ n } ${ n === 1 ? one : many }`;

/** The checklist's line for each check while it runs. */
export const INSTALL_CHECK_RUNNING = {
  local: 'Looking for this Rancher\'s own cluster…',
  nodes: 'Counting nodes…',
  size:  'Measuring the node…',
  arch:  'Reading the node\'s architecture…',
  fleet: 'Checking that Fleet can trust this Rancher\'s certificate…',
};

/** What a check that could not be answered says, by what it was about. */
const COULD_NOT = {
  local: 'this Rancher\'s own cluster', nodes: 'the nodes', size: 'the node\'s size', arch: 'the architecture', fleet: 'Rancher\'s certificate settings',
};

/** A check that failed to read: blocks, like a failed one, and quotes Rancher's message. */
export function installCheckUnreadable(id, message) {
  return {
    id,
    state:  'error',
    text:   `Workbench couldn't check ${ COULD_NOT[id] || id }.`,
    quote:  String(message || 'No answer in 10 seconds.').replace(/\s+/g, ' ').trim().slice(0, 300),
    fix:    'Press Check again. If it keeps failing, your account may not be able to read this Rancher\'s nodes.',
    blocks: true,
  };
}

/** `local`: the cluster Rancher runs on is there and readable. `cluster` is its management object, or null. */
export function installCheckLocal(cluster) {
  if (cluster) {
    return {
      id: 'local', state: 'ok', text: 'Workbench can see this Rancher\'s own cluster.', fix: '', quote: '', blocks: false,
    };
  }

  return {
    id:     'local',
    state:  'error',
    text:   'Workbench can\'t see this Rancher\'s own cluster.',
    fix:    'Workbench installs into the cluster Rancher itself runs on. A hosted Rancher that hides it can\'t run Workbench.',
    quote:  '',
    blocks: true,
  };
}

/**
 * `fleet`: Fleet's agents can trust this Rancher's certificate (fleet-tls.mjs, read by install-checks.ts). Workspaces are
 * Fleet Bundles, so without it setup would finish and no workspace would ever start; it blocks, with the setting to
 * change. `fleet` is `{ blocked, mode }` as read.
 */
export function installCheckFleet(fleet = {}) {
  if (!fleet.blocked) {
    return {
      id: 'fleet', state: 'ok', text: 'Fleet can trust this Rancher\'s certificate.', fix: '', quote: '', blocks: false,
    };
  }

  return {
    id:     'fleet',
    state:  'error',
    text:   'Fleet can\'t trust this Rancher\'s certificate, so no workspace would start.',
    quote:  `agent-tls-mode is ${ fleet.mode || 'strict' } and cacerts is empty`,
    fix:    `This Rancher's certificate is from a public authority, and Strict only trusts the one in cacerts. ${ fleet.fix || '' }`.trim(),
    blocks: true,
  };
}

/** `nodes`: exactly one node (D3: more are refused with a message). */
export function installCheckNodes(nodes) {
  const n = (nodes || []).length;

  if (n === 1) {
    return {
      id: 'nodes', state: 'ok', text: 'This Rancher runs on one node.', fix: '', quote: '', blocks: false,
    };
  }

  return {
    id:     'nodes',
    state:  'error',
    text:   n ? `This Rancher runs on ${ n } nodes. Workbench keeps conversations and checkouts in folders on one node, so it only works on a single-node Rancher for now.` : 'This Rancher\'s cluster lists no nodes.',
    fix:    'Install Workbench on a single-node Rancher, such as Rancher in Docker or a one-node K3s.',
    quote:  '',
    blocks: true,
  };
}

/** `size`: CPU, memory and free disk against the floor (blocks) and the recommendation (warns). */
export function installCheckSize(node, summary, size = INSTALL_SIZE) {
  const have = installNodeSize(node, summary);
  const { floor, recommended } = size;
  const disk = have.diskGiB;
  const short = [];

  if (have.cpu < floor.cpu) {
    short.push(['cpu', `${ plural(have.cpu, 'CPU') }`, `${ plural(floor.cpu, 'CPU') }`]);
  }
  if (have.memGiB < floor.memGiB) {
    short.push(['mem', `${ have.memShown } GiB of memory`, `${ floor.memGiB } GiB`]);
  }
  if (disk !== null && disk < floor.diskGiB) {
    short.push(['disk', `${ disk } GiB of free disk`, `${ floor.diskGiB } GiB`]);
  }
  const all = `${ plural(have.cpu, 'CPU') }, ${ have.memShown } GiB of memory and ${ disk === null ? 'an unknown amount of' : disk } GiB of free disk`.replace('an unknown amount of GiB of free disk', 'free disk Workbench could not read');
  const well = `${ plural(recommended.cpu, 'CPU') }, ${ recommended.memGiB } GiB and ${ recommended.diskGiB } GiB`;

  if (short.length) {
    const join = (xs) => (xs.length > 1 ? `${ xs.slice(0, -1).join(', ') } and ${ xs[xs.length - 1] }` : xs[0]);

    return {
      id:     'size',
      state:  'error',
      text:   `This node has ${ join(short.map((s) => s[1])) }. Workbench needs at least ${ join(short.map((s) => s[2])) }, and works well from ${ well }.`,
      fix:    'Give the node more memory or disk, then press Check again.',
      quote:  '',
      blocks: true,
      have,
    };
  }
  if (have.cpu < recommended.cpu || have.memGiB < recommended.memGiB || (disk !== null && disk < recommended.diskGiB)) {
    return {
      id: 'size', state: 'warn', text: `This node has ${ all }. Workbench works well from ${ well }.`, fix: 'Setup will work. A second workspace may not start.', quote: '', blocks: false, have,
    };
  }

  return {
    id: 'size', state: 'ok', text: `The node has ${ all }.`, fix: '', quote: '', blocks: false, have,
  };
}

/** `arch`: the node's architecture is one every image setup pulls is built for. */
export function installCheckArch(node) {
  const arch = String(node?.status?.nodeInfo?.architecture || node?.metadata?.labels?.['kubernetes.io/arch'] || '');

  if (arch === 'amd64') {
    return {
      id: 'arch', state: 'ok', text: 'The node is amd64.', fix: '', quote: '', blocks: false,
    };
  }
  if (INSTALL_ARCHES.includes(arch)) {
    return {
      id:     'arch',
      state:  'warn',
      text:   `The node is ${ arch }. Workbench's services run there; the browser workspaces use for end-to-end tests is built for amd64 only.`,
      fix:    'Setup will work. End-to-end tests in workspaces will not run on this node.',
      quote:  '',
      blocks: false,
    };
  }

  return {
    id:     'arch',
    state:  'error',
    text:   `This node is ${ arch || 'of an unknown architecture' }. Workbench's images are built for amd64 and arm64.`,
    fix:    'Use an amd64 or arm64 node.',
    quote:  '',
    blocks: true,
  };
}

/** The time line, last in the list: what the measured run took. */
export function installTimeLine(measured = INSTALL_MEASURED) {
  return {
    id:     'time',
    state:  'info',
    text:   `About ${ installMeasuredWords(measured) } and ${ measured.gigabytes } GB of downloads on a node that has none of the images.`,
    fix:    '',
    quote:  '',
    blocks: false,
  };
}

/**
 * `leftover`: what an earlier Dev left on this cluster, from read-only facts:
 *   `devSystem`, `devAgents`  the namespaces, or null; `phase: 'Terminating'` is a removal that did not finish
 *   `holder`                  what holds a Terminating namespace ("APIService ..."), when known
 *   `devApi`                  the dev-api Deployment, or null; its `dev.rancher.io/version` label is its release
 *   `apiService`              Dev's APIService, or null
 *   `ours`                    this bundle's version
 *   `workspaces`, `conversations`  counts read from the cluster (conversations from the node annotation)
 *   `keptFolders`             the node's `dev.rancher.io/folders-kept` record: `{ conversations, bytes }`, or null
 * Returns `{ kind, line }` with kind `none`, `services`, `newer`, `terminating` or `folders`.
 */
export function installLeftover(facts) {
  const f = facts || {};
  const terminating = [f.devSystem, f.devAgents].find((ns) => ns?.status?.phase === 'Terminating' || ns?.metadata?.deletionTimestamp);

  if (terminating) {
    return {
      kind: 'terminating',
      line: {
        id:     'leftover',
        state:  'warn',
        text:   `An earlier removal of Workbench did not finish. The ${ terminating.metadata?.name || 'dev-system' } namespace is still deleting.`,
        quote:  f.holder ? `held by ${ f.holder }` : '',
        fix:    'Remove everything first finishes it. Then set Workbench up as new.',
        blocks: false,
      },
    };
  }
  if (f.devApi || f.apiService || f.devAgents) {
    const theirs = String(f.devApi?.metadata?.labels?.['dev.rancher.io/version'] || '');
    const newer = theirs && f.ours && compareVersions(theirs, f.ours) > 0;
    const facts = [
      theirs ? `Workbench ${ theirs }` : '',
      f.services !== undefined ? plural(f.services, 'service') : '',
      f.workspaces !== undefined ? plural(f.workspaces, 'workspace') : '',
    ].filter(Boolean).join(' · ');

    return {
      kind: newer ? 'newer' : 'services',
      line: {
        id:     'leftover',
        state:  'info',
        text:   newer ? `Workbench was set up on this Rancher before, by a newer version (${ theirs }) than this one (${ f.ours }).` : 'Workbench was set up on this Rancher before. Its services are still here.',
        quote:  facts,
        fix:    newer ? 'Use what\'s here keeps the newer services.' : '',
        blocks: false,
      },
    };
  }
  if (f.keptFolders) {
    const k = f.keptFolders;
    const gb = Number(k.bytes) > 0 ? `${ (Number(k.bytes) / 1e9).toFixed(1) } GB` : '';

    return {
      kind: 'folders',
      line: {
        id:     'leftover',
        state:  'info',
        text:   'Conversations from an earlier setup are still on this node. Setup brings them back.',
        quote:  [Number.isFinite(Number(k.conversations)) ? plural(Number(k.conversations), 'conversation') : '', gb].filter(Boolean).join(' · '),
        fix:    '',
        blocks: false,
      },
    };
  }

  return { kind: 'none', line: null };
}

/** Two releases in order: above zero when `a` is the later. */
export function compareVersions(a, b) {
  const l = String(a || '').split('.').map((n) => Number(n) || 0);
  const r = String(b || '').split('.').map((n) => Number(n) || 0);

  for (let i = 0; i < 3; i++) {
    if ((l[i] || 0) !== (r[i] || 0)) {
      return (l[i] || 0) - (r[i] || 0);
    }
  }

  return 0;
}

/**
 * Every line, in order, from what was read. `reads` holds `cluster`, `nodes` and `summary` (each a value, or an
 * `{ error }` for a read that failed, or undefined while it runs). `size` only warns when Dev is already here.
 */
export function installChecksFrom(reads = {}, { leftover = null, sizeWarnOnly = false } = {}) {
  const lines = [];
  const failed = (r) => r && typeof r === 'object' && 'error' in r && Object.keys(r).length === 1;

  if (leftover?.line) {
    lines.push(leftover.line);
  }
  if (reads.cluster === undefined) {
    lines.push({ id: 'local', state: 'running', text: INSTALL_CHECK_RUNNING.local, fix: '', quote: '', blocks: true });
  } else {
    lines.push(failed(reads.cluster) ? installCheckUnreadable('local', reads.cluster.error) : installCheckLocal(reads.cluster));
  }
  const nodes = reads.nodes;
  const node = Array.isArray(nodes) ? nodes[0] : null;

  if (nodes === undefined) {
    for (const id of ['nodes', 'size', 'arch']) {
      lines.push({ id, state: 'running', text: INSTALL_CHECK_RUNNING[id], fix: '', quote: '', blocks: true });
    }
  } else if (failed(nodes)) {
    for (const id of ['nodes', 'size', 'arch']) {
      lines.push(installCheckUnreadable(id, nodes.error));
    }
  } else {
    lines.push(installCheckNodes(nodes));
    if (reads.summary === undefined) {
      lines.push({ id: 'size', state: 'running', text: INSTALL_CHECK_RUNNING.size, fix: '', quote: '', blocks: true });
    } else if (!node) {
      lines.push(installCheckUnreadable('size', 'No node to measure.'));
    } else {
      let size = installCheckSize(node, failed(reads.summary) ? null : reads.summary);

      if (sizeWarnOnly && size.state === 'error') {
        size = { ...size, state: 'warn', blocks: false, fix: 'Workbench\'s services already run here, so this does not stop you. A workspace may not start.' };
      }
      lines.push(size);
    }
    lines.push(node ? installCheckArch(node) : installCheckUnreadable('arch', 'No node to read.'));
  }
  if (reads.fleet === undefined) {
    lines.push({ id: 'fleet', state: 'running', text: INSTALL_CHECK_RUNNING.fleet, fix: '', quote: '', blocks: true });
  } else {
    lines.push(failed(reads.fleet) ? installCheckUnreadable('fleet', reads.fleet.error) : installCheckFleet(reads.fleet));
  }

  return lines;
}

/** How many lines keep setup from starting, and whether any is still running. */
export function installChecksSummary(lines) {
  const blocking = (lines || []).filter((l) => l.blocks && l.state !== 'running').length;
  const running = (lines || []).some((l) => l.state === 'running');

  return {
    blocking, running, ready: !running && blocking === 0, text: blocking ? `Setup is blocked by ${ plural(blocking, 'check') }.` : '',
  };
}

/** "Checked just now", "Checked 20 s ago", "Checked 3 min ago". */
export function installCheckedWhen(at, now) {
  if (!at) {
    return 'Checking this Rancher…';
  }
  const s = Math.max(0, Math.round((now - at) / 1000));

  if (s < 10) {
    return 'Checked just now';
  }

  return s < 60 ? `Checked ${ s } s ago` : `Checked ${ Math.floor(s / 60) } min ago`;
}

/**
 * What each preview draws (`?setup-gate=checks-<id>`): the reads and the leftover facts a real cluster would give,
 * so a preview runs the same code as a check. Nothing is read or written for a preview.
 */
export function installCheckPreview(id, ours = '0.3.0') {
  const node = (cpu, memKi, arch = 'amd64') => ({
    metadata: { name: 'node-1', labels: { 'kubernetes.io/arch': arch } },
    status:   { capacity: { cpu: String(cpu), memory: `${ memKi }Ki` }, nodeInfo: { architecture: arch } },
  });
  const summary = (gib) => ({ node: { fs: { availableBytes: gib * GiB } } });
  const healthy = {
    cluster: { id: 'local' }, nodes: [node(4, 16_194_592)], summary: summary(82), fleet: { blocked: false, mode: 'system-store' },
  };
  const reads = {
    running:                { cluster: undefined, nodes: undefined, summary: undefined, fleet: undefined },
    fleet:                  { ...healthy, fleet: { blocked: true, mode: 'strict', fix: 'Press Set it for me to set agent-tls-mode to System Store, or set it yourself in Rancher\'s Global Settings and press Check again.' } },
    local:                  { ...healthy, cluster: null },
    nodes:                  { ...healthy, nodes: [node(4, 16_194_592), node(4, 16_194_592), node(4, 16_194_592)] },
    size:                   { ...healthy, nodes: [node(2, 3_980_000)], summary: summary(12) },
    'size-warn':            { ...healthy, nodes: [node(2, 8_000_000)], summary: summary(34) },
    arch:                   { ...healthy, nodes: [node(4, 16_194_592, 's390x')] },
    unreadable:             { ...healthy, nodes: { error: 'nodes is forbidden: User "u-abc12" cannot list resource "nodes" in API group "" at the cluster scope' } },
    leftover:               healthy,
    'leftover-terminating': healthy,
    'leftover-folders':     healthy,
    'leftover-newer':       healthy,
  }[id] || healthy;
  const ns = (name, terminating = false) => ({ metadata: { name, ...(terminating ? { deletionTimestamp: '2026-11-28T10:00:00Z' } : {}) }, status: { phase: terminating ? 'Terminating' : 'Active' } });
  const facts = {
    leftover: {
      devSystem: ns('dev-system'), devAgents: ns('dev-agents'), devApi: { metadata: { labels: { 'dev.rancher.io/version': ours } } }, apiService: {}, ours, services: 4, workspaces: 2,
    },
    'leftover-newer': {
      devSystem: ns('dev-system'), devAgents: ns('dev-agents'), devApi: { metadata: { labels: { 'dev.rancher.io/version': '9.9.9' } } }, apiService: {}, ours, services: 4, workspaces: 2,
    },
    'leftover-terminating': { devSystem: ns('dev-system', true), holder: 'APIService v1.ui.dev-extension' },
    'leftover-folders':     { keptFolders: { conversations: 14, bytes: 2.1e9 } },
  }[id] || null;

  return { reads, leftover: installLeftover(facts) };
}

/** The preview ids, for visual-parity and the tests. */
export const INSTALL_CHECK_PREVIEWS = ['running', 'local', 'nodes', 'size', 'size-warn', 'arch', 'fleet', 'unreadable', 'leftover', 'leftover-terminating', 'leftover-folders', 'leftover-newer'];
