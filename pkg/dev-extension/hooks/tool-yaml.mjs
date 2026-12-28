// Pure view-model and YAML helpers for Live Hooks Phase 5 `tool` hooks (`LH5.2`-`LH5.4`).
//
// Zero Node or DOM dependencies so both Vue components and `node --test` import it directly.

export const DEFAULT_TOOL_IMAGES = Object.freeze(['quay.io', 'ghcr.io', 'docker.io/library']);
export const DEFAULT_TOOL_LIMITS = Object.freeze({
  cpu:           2,
  memory:        '4Gi',
  maxRunning:    2,
  maxLeaseHours: 8,
});

/**
 * The line under Settings' allowed images that says how open the list is: which entries let in any image on a whole
 * registry (a bare registry, or Docker Hub's official images), or '' when none does.
 */
export function toolImagesOpenLine(text) {
  const open = String(text || '')
    .split(/\r?\n/)
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => s && (!s.includes('/') || /^(index\.)?docker\.io\/library$/i.test(s)));

  if (!open.length) {
    return '';
  }
  const names = open.length === 1 ? open[0] : `${ open.slice(0, -1).join(', ') } or ${ open[open.length - 1] }`;

  return `Any image anyone publishes on ${ names } can run as a tool. To allow one organization's images only, write it after the registry, like ${ open[0].split('/')[0] }/your-org.`;
}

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
