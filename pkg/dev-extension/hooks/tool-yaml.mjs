// Pure view-model and YAML helpers for Live Hooks Phase 5 `tool` hooks (`LH5.2`-`LH5.4`).
//
// Zero Node or DOM dependencies so both Vue components and `node --test` import it directly.

export const TOOL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,19}$/;
export const TOOL_SCOPES = Object.freeze(['workspace', 'personal']);
export const DEFAULT_TOOL_IMAGES = Object.freeze(['quay.io', 'ghcr.io', 'docker.io/library']);
export const DEFAULT_TOOL_LIMITS = Object.freeze({
  cpu:           2,
  memory:        '4Gi',
  maxRunning:    2,
  maxLeaseHours: 8,
});

/** Extract the registry / leading prefix segment of an image reference for user-facing messages. */
export function imageRegistryOf(image) {
  const s = String(image || '').trim();

  if (!s) {
    return '';
  }
  const firstSlash = s.indexOf('/');

  if (firstSlash === -1) {
    return 'docker.io';
  }
  const head = s.slice(0, firstSlash);

  if (head.includes('.') || head.includes(':') || head === 'localhost') {
    return head;
  }

  return 'docker.io';
}

/**
 * Boundary-safe image prefix check matching `dev-api/hooks-validate.mjs` (`D4`).
 * Returns `{ allowed, matchedPrefix, registry }`.
 */
export function checkToolImageAllowed(image, allowlist = DEFAULT_TOOL_IMAGES) {
  const clean = String(image || '').trim();
  const list = Array.isArray(allowlist) ? allowlist : DEFAULT_TOOL_IMAGES;
  const registry = imageRegistryOf(clean);

  if (!clean) {
    return { allowed: false, matchedPrefix: '', registry };
  }
  for (const raw of list) {
    const prefix = String(raw || '').trim().replace(/\/+$/, '');

    if (!prefix) {
      continue;
    }
    if (clean === prefix || clean.startsWith(`${ prefix }/`)) {
      return { allowed: true, matchedPrefix: prefix, registry };
    }
  }

  return { allowed: false, matchedPrefix: '', registry };
}

/**
 * Decide whether the signed-in person may add or start user tools (`D3`, `T-11`).
 * Mirrors `userToolAllowedForCaller` in `dev-api/user-tools.mjs`.
 */
export function checkUserToolsAccess(settings = {}, { admin = false, userId = '', owner = '' } = {}) {
  if (settings?.hooksToolsEnabled === false) {
    return {
      allowed:    false,
      clusterOff: true,
      reason:     'An administrator turned off people\'s own tools. Running ones stop when their time is up.',
    };
  }
  if (admin) {
    return { allowed: true, clusterOff: false, reason: '' };
  }
  const uid = String(userId || '').trim();
  const login = String(owner || '').trim();
  const users = Array.isArray(settings?.hooksToolsUsers) ? settings.hooksToolsUsers : [];
  const granted = users.some((entry) => {
    if (typeof entry === 'string') {
      return (uid && entry === uid) || (login && entry === login);
    }

    return Boolean(entry && ((uid && entry.id === uid) || (login && entry.login === login)));
  });

  if (granted) {
    return { allowed: true, clusterOff: false, reason: '' };
  }

  return {
    allowed:    false,
    clusterOff: false,
    reason:     'An administrator has not let you run tools of your own, so these cannot start.',
  };
}

/** Singular/plural running-workspace meta segment for `HooksPage.vue` (Designer Guardrail #3). */
export function formatRunningWorkspacesMeta(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));

  if (n === 0) {
    return '';
  }

  return n === 1 ? 'running for 1 workspace' : `running for ${ n } workspaces`;
}

/** Summary line above `Tools.vue` `"Your tools"` section (`design.md` §6.3, Designer Guardrail #3). */
export function formatYourToolsSummary({
  runningCount = 0,
  maxRunning = DEFAULT_TOOL_LIMITS.maxRunning,
  clusterOff = false,
  allowed = true,
} = {}) {
  if (clusterOff) {
    return {
      tone: 'muted',
      text: 'An administrator turned off people\'s own tools. Running ones stop when their time is up.',
    };
  }
  if (!allowed) {
    return {
      tone: 'muted',
      text: 'An administrator has not let you run tools of your own, so these cannot start.',
    };
  }
  const n = Math.max(0, Math.floor(Number(runningCount) || 0));
  const max = Math.max(1, Math.floor(Number(maxRunning) || DEFAULT_TOOL_LIMITS.maxRunning));

  if (n >= max) {
    const verb = n === 1 ? '1 is running' : `${ n } are running`;

    return {
      tone: 'attention',
      text: `You can run ${ max } at once, and ${ verb }. Stop one to start another.`,
    };
  }
  const verb = n === 1 ? '1 is running' : `${ n } are running`;

  return {
    tone: 'muted',
    text: `Defined in your hooks. You can run ${ max } at once; ${ verb }.`,
  };
}

function unquoteYaml(raw) {
  const s = String(raw ?? '').trim();

  if ((s.startsWith('\'') && s.endsWith('\'') && s.length >= 2)) {
    return s.slice(1, -1).replace(/''/g, '\'');
  }
  if ((s.startsWith('"') && s.endsWith('"') && s.length >= 2)) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }

  return s;
}

function quoteYaml(val) {
  const s = String(val ?? '');

  if (s === '') {
    return '\'\'';
  }
  if (/^[A-Za-z0-9._:/@-]+$/.test(s) && !['true', 'false', 'null', 'yes', 'no'].includes(s.toLowerCase())) {
    return s;
  }

  return JSON.stringify(s);
}

/** Parse a `kind: tool` YAML document into a Form-friendly model for `HookToolEditor.vue`. */
export function parseToolYamlToModel(source, fallbackId = '') {
  const model = {
    name:        String(fallbackId || '').replace(/^u-/, ''),
    label:       '',
    what:        '',
    scope:       'workspace',
    image:       '',
    commandText: '',
    argsText:    '',
    envText:     '',
    port:        '8888',
    scheme:      'http',
    storage:     'scratch',
    cpu:         '1',
    memory:      '1Gi',
    lease:       '90',
    ready:       '',
  };
  const lines = String(source || '').replace(/\r\n/g, '\n').split('\n');
  let section = '';
  const command = [];
  const args = [];
  const envLines = [];
  const mounts = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0) {
      section = '';
      const m = trimmed.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/);

      if (!m) {
        continue;
      }
      const key = m[1];
      const rest = m[2].trim();

      if (!rest) {
        section = key;
        continue;
      }
      if (rest.startsWith('[') && rest.endsWith(']')) {
        const items = rest.slice(1, -1).split(',').map((x) => unquoteYaml(x)).filter(Boolean);

        if (key === 'command') {
          command.push(...items);
        } else if (key === 'args') {
          args.push(...items);
        } else if (key === 'mounts') {
          mounts.push(...items);
        }
        continue;
      }
      const val = unquoteYaml(rest);

      if (key === 'name') {
        model.name = val;
      } else if (key === 'label') {
        model.label = val;
      } else if (key === 'what') {
        model.what = val;
      } else if (key === 'scope') {
        model.scope = val === 'personal' ? 'personal' : 'workspace';
      } else if (key === 'image') {
        model.image = val;
      } else if (key === 'port') {
        model.port = val;
      } else if (key === 'scheme') {
        model.scheme = val === 'https' ? 'https' : 'http';
      } else if (key === 'lease') {
        model.lease = val;
      } else if (key === 'ready') {
        model.ready = val;
      }
    } else if (section) {
      if (trimmed.startsWith('- ')) {
        const val = unquoteYaml(trimmed.slice(2));

        if (section === 'command') {
          command.push(val);
        } else if (section === 'args') {
          args.push(val);
        } else if (section === 'mounts') {
          mounts.push(val);
        }
      } else {
        const kv = trimmed.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);

        if (!kv) {
          continue;
        }
        const subKey = kv[1];
        const subVal = unquoteYaml(kv[2]);

        if (section === 'env') {
          envLines.push(`${ subKey }=${ subVal }`);
        } else if (section === 'resources') {
          if (subKey === 'cpu') {
            model.cpu = subVal;
          } else if (subKey === 'memory') {
            model.memory = subVal;
          }
        }
      }
    }
  }

  model.commandText = command.join(' ');
  model.argsText = args.join(' ');
  model.envText = envLines.join('\n');
  model.storage = mounts.includes('workspace') ? 'workspace' : 'scratch';

  return model;
}

/** Serialize the `HookToolEditor.vue` form model into `hooksValidateToolYaml`-compliant YAML. */
export function serializeToolModelToYaml(model = {}) {
  const lines = [
    'kind: tool',
    'apiVersion: 1',
    `name: ${ quoteYaml(String(model.name || '').trim()) }`,
    `label: ${ quoteYaml(String(model.label || model.name || '').trim()) }`,
  ];
  const what = String(model.what || '').trim();

  if (what) {
    lines.push(`what: ${ quoteYaml(what) }`);
  }
  const scope = model.scope === 'personal' ? 'personal' : 'workspace';

  if (scope === 'personal') {
    lines.push('scope: personal');
  }
  lines.push(`image: ${ quoteYaml(String(model.image || '').trim()) }`);

  const command = String(model.commandText || '').trim().split(/\s+/).filter(Boolean);

  if (command.length > 0) {
    lines.push('command:');
    for (const c of command) {
      lines.push(`  - ${ quoteYaml(c) }`);
    }
  }

  const args = String(model.argsText || '').trim().split(/\s+/).filter(Boolean);

  if (args.length > 0) {
    lines.push('args:');
    for (const a of args) {
      lines.push(`  - ${ quoteYaml(a) }`);
    }
  }

  const envEntries = String(model.envText || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const idx = l.indexOf('=');

      return idx > 0 ? [l.slice(0, idx).trim(), l.slice(idx + 1)] : null;
    })
    .filter(Boolean);

  if (envEntries.length > 0) {
    lines.push('env:');
    for (const [k, v] of envEntries) {
      lines.push(`  ${ k }: ${ quoteYaml(v) }`);
    }
  }

  const portNum = Number(model.port);

  lines.push(`port: ${ Number.isFinite(portNum) && portNum > 0 ? Math.floor(portNum) : String(model.port || '8888').trim() }`);
  lines.push(`scheme: ${ model.scheme === 'https' ? 'https' : 'http' }`);
  lines.push('mounts:');
  lines.push(`  - ${ scope !== 'personal' && model.storage === 'workspace' ? 'workspace' : 'scratch' }`);
  lines.push('resources:');
  lines.push(`  cpu: ${ quoteYaml(String(model.cpu || '500m').trim()) }`);
  lines.push(`  memory: ${ quoteYaml(String(model.memory || '512Mi').trim()) }`);
  if (scope !== 'personal') {
    const leaseNum = Number(model.lease);

    lines.push(`lease: ${ Number.isFinite(leaseNum) && leaseNum > 0 ? Math.floor(leaseNum) : String(model.lease || '90').trim() }`);
  }

  const ready = String(model.ready || '').trim();

  if (ready) {
    lines.push(`ready: ${ quoteYaml(ready) }`);
  }

  return `${ lines.join('\n') }\n`;
}

/** Generate starter YAML for a new tool hook (`design.md` §3.4 & §6.2). */
export function toolStarterYaml({
  name = 'notebook',
  label = '',
  image = 'quay.io/jupyter/base-notebook:latest',
  scope = 'workspace',
} = {}) {
  const cleanName = String(name || 'notebook').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 20) || 'notebook';
  const cleanLabel = String(label || '').trim() || cleanName
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  const cleanScope = scope === 'personal' ? 'personal' : 'workspace';

  return serializeToolModelToYaml({
    name:        cleanName,
    label:       cleanLabel,
    what:        cleanScope === 'personal' ? 'A standing personal container tool.' : 'A container tool for your workspaces.',
    scope:       cleanScope,
    image,
    commandText: '',
    argsText:    '',
    envText:     '',
    port:        '8888',
    scheme:      'http',
    storage:     'scratch',
    cpu:         '500m',
    memory:      '512Mi',
    lease:       '90',
    ready:       '',
  });
}
