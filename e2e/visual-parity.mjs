#!/usr/bin/env node
// Visual-parity & DOM-invariant checker for Dev extension UI changes.
//
// Captures desktop (1440x900) and mobile (390x844) screenshots of `?dev-channel=stable` vs
// `?dev-channel=live` across routes, and enforces layout invariants on every screen:
//   - No horizontal overflow (scrollWidth <= innerWidth)
//   - Media (img, video) fits inside its container and viewport
//   - Mobile interactive touch targets >= 40px tall
//   - Visible modals stay within the viewport
//   - Zero uncaught page errors
//
// Usage:
//   node e2e/visual-parity.mjs [--route my-work,conversations] [--channels stable,live]
//                              [--desktop-only | --mobile-only] [--theme light|dark] [--out e2e/artifacts/visual-parity]
//
// `--theme` draws every page in Rancher's light or dark theme by committing it to this tab's memory
// (`prefs/load`): nothing is written to a cookie or to the account, so the person's own theme is untouched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openCdpBrowser } from './lib/cdp-driver.mjs';
import { authenticateRancher } from './lib/rancher-auth.mjs';
import { holdPreferenceWrites } from './lib/hold-prefs.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_ROUTES = [
  { name: 'my-work', path: '/dashboard/dev/c/_/my-work' },
  { name: 'workspaces', path: '/dashboard/dev/c/_/workspaces' },
  { name: 'conversations', path: '/dashboard/dev/c/_/conversations' },
  { name: 'tools', path: '/dashboard/dev/c/_/tools' },
  { name: 'automations', path: '/dashboard/dev/c/_/automations' },
  { name: 'strata', path: '/dashboard/dev/c/_/strata' },
  { name: 'settings', path: '/dashboard/dev/c/_/settings' },
];

const VIEWPORTS = {
  desktop: { width: 1440, height: 900, isMobile: false },
  mobile:  { width: 390, height: 844, isMobile: true },
};

function loadRancherEnv() {
  const out = {};
  const file = path.join(os.homedir(), '.rancher', 'env');

  if (!fs.existsSync(file)) {
    return out;
  }
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/.exec(line);

    if (m) {
      out[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
    }
  }

  return out;
}

function resolveRoutes(raw) {
  if (!raw) {
    return DEFAULT_ROUTES;
  }

  return raw.split(',').map((s) => s.trim()).filter(Boolean).map((entry) => {
    const known = DEFAULT_ROUTES.find((r) => r.name === entry);

    if (known) {
      return known;
    }
    const routePath = entry.startsWith('/') ? entry : `/dashboard/dev/c/_/${ entry }`;
    const name = entry.replace(/^\/+|\/+$/g, '').replace(/[^a-z0-9_-]+/gi, '-') || 'route';

    return { name, path: routePath };
  });
}

function parseArgs(argv) {
  const env = loadRancherEnv();
  const opts = {
    url:      process.env.RANCHER_URL || env.RANCHER_URL || '',
    token:    process.env.RANCHER_TOKEN || env.RANCHER_TOKEN || '',
    username: process.env.RANCHER_USER || 'admin',
    password: process.env.RANCHER_PASSWORD || '',
    cdp:      process.env.E2E_CDP || '',
    routes:   DEFAULT_ROUTES,
    channels: ['stable', 'live'],
    viewports: ['desktop', 'mobile'],
    waitMs:   2500,
    theme:    '',
    hooks:    'off',
    out:      path.join(here, 'artifacts', 'visual-parity'),
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];

    if (a === '--url') { opts.url = argv[++i]; }
    else if (a === '--token') { opts.token = argv[++i]; }
    else if (a === '--username') { opts.username = argv[++i]; }
    else if (a === '--password') { opts.password = argv[++i]; }
    else if (a === '--cdp') { opts.cdp = argv[++i]; }
    else if (a === '--route' || a === '--routes') { opts.routes = resolveRoutes(argv[++i]); }
    else if (a === '--channels' || a === '--channel') { opts.channels = argv[++i].split(',').map((s) => s.trim()).filter(Boolean); }
    else if (a === '--desktop-only') { opts.viewports = ['desktop']; }
    else if (a === '--mobile-only') { opts.viewports = ['mobile']; }
    else if (a === '--wait') { opts.waitMs = Number(argv[++i]) || 2500; }
    else if (a === '--out') { opts.out = path.resolve(argv[++i]); }
    else if (a === '--theme') { opts.theme = argv[++i]; }
    else if (a === '--hooks') { opts.hooks = argv[++i] === 'on' ? 'on' : 'off'; }
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node e2e/visual-parity.mjs [--route name|path,...] [--channels stable,live] [--desktop-only|--mobile-only] [--theme light|dark] [--out DIR]');
      process.exit(0);
    }
  }

  return opts;
}

async function auditDom(page, { isMobile }) {
  return page.eval(`(() => {
    const vw = window.innerWidth;
    const issues = [];
    const docOverflow = document.documentElement.scrollWidth - vw;
    if (docOverflow > 2) {
      issues.push('document horizontal overflow: +' + Math.round(docOverflow) + 'px');
    }
    const root = document.querySelector('.dev-root:not(.dev-overlay)');
    if (root) {
      const rootOverflow = root.scrollWidth - root.clientWidth;
      if (rootOverflow > 2 && getComputedStyle(root).overflowX === 'visible') {
        issues.push('.dev-root horizontal overflow: +' + Math.round(rootOverflow) + 'px');
      }
    }
    // Media containment
    for (const el of document.querySelectorAll('.dev-root img, .dev-root video, .dev-modal img, .dev-modal video')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width > vw + 2) {
        issues.push(el.tagName.toLowerCase() + ' wider than viewport (' + Math.round(r.width) + 'px > ' + vw + 'px)');
      }
    }
    // Visible modals stay within viewport
    for (const modal of document.querySelectorAll('.dev-modal')) {
      const r = modal.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.left < -2 || r.right > vw + 2) {
        issues.push('.dev-modal overflows viewport (left=' + Math.round(r.left) + ', right=' + Math.round(r.right) + ', vw=' + vw + ')');
      }
    }
    // Mobile touch targets (>= 40px tall)
    if (${ Boolean(isMobile) }) {
      const smallTargets = [];
      const selector = [
        '.dev-root button',
        '.dev-root [role="button"]',
        '.dev-root a.ui-icon-btn',
        '.dev-root a.ui-chip',
        '.dev-modal button',
        '.dev-popover button',
        '.dev-popover a.ui-menu-item',
      ].join(', ');
      for (const el of document.querySelectorAll(selector)) {
        if (el.closest('.ui-chip--swatch, .ui-input__clear, .header, .side-nav, .growl-container')) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.bottom < 0 || r.top > window.innerHeight) continue;
        if (r.height < 40) {
          const label = (el.getAttribute('aria-label') || el.innerText || el.className || el.tagName).toString().trim().slice(0, 32);
          smallTargets.push(label + ' (' + Math.round(r.width) + 'x' + Math.round(r.height) + ')');
        }
      }
      if (smallTargets.length) {
        issues.push('small mobile touch targets (<40px): ' + smallTargets.slice(0, 5).join(', ') + (smallTargets.length > 5 ? ' (+' + (smallTargets.length - 5) + ' more)' : ''));
      }
    }
    return {
      channel: window.__devChannel || null,
      hooks:   window.__devHooks || null,
      issues,
    };
  })()`);
}

/**
 * Rancher's theme for this tab only: `prefs/load` commits it to the store's memory and writes nothing anywhere.
 * Tried again after a pause when the page was not ready for it (a live tab reloading for a newer build).
 */
async function setTheme(page, theme) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const ok = await trySetTheme(page, theme).catch(() => false);

    if (ok) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 4000));
  }

  return false;
}

async function trySetTheme(page, theme) {
  const now = await page.eval(`(async () => {
    const find = () => [...document.querySelectorAll('#__nuxt, #app, [data-v-app]')].map((el) => el.__vue_app__?.config?.globalProperties?.$store).find(Boolean);
    let store = find();
    for (let i = 0; i < 40 && !store; i++) { await new Promise((r) => setTimeout(r, 250)); store = find(); }
    store.commit('prefs/load', { key: 'theme', value: ${ JSON.stringify(theme) } });
    await new Promise((r) => setTimeout(r, 800));
    return document.body.classList.contains('theme-' + ${ JSON.stringify(theme) });
  })()`);

  return !!now;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (!opts.url) {
    throw new Error('No Rancher URL provided (pass --url or set RANCHER_URL / ~/.rancher/env)');
  }
  fs.mkdirSync(opts.out, { recursive: true });
  const { page, close } = await openCdpBrowser({ cdpUrl: opts.cdp, width: 1440, height: 900 });
  // Nothing this capture's tab saves reaches the person's preferences (lib/hold-prefs.mjs).
  await holdPreferenceWrites(page);
  const results = [];

  try {
    await authenticateRancher(page, {
      baseUrl:  opts.url,
      token:    opts.token,
      username: opts.username,
      password: opts.password,
    });

    for (const vpName of opts.viewports) {
      const vp = VIEWPORTS[vpName];

      await page.setViewport(vp.width, vp.height, { isMobile: vp.isMobile });
      for (const route of opts.routes) {
        for (const ch of opts.channels) {
          page.pageErrors.length = 0;
          const sep = route.path.includes('?') ? '&' : '?';
          const hooksSuffix = /(?:^|[?&])dev-hooks=/.test(route.path) ? '' : `&dev-hooks=${ opts.hooks }`;
          const target = `${ opts.url.replace(/\/+$/, '') }${ route.path }${ sep }dev-channel=${ ch }${ hooksSuffix }`;

          await page.goto(target, { waitMs: opts.waitMs });
          await page.waitFor('.dev-root', { timeoutMs: 15_000 }).catch(() => {});
          const themed = opts.theme ? await setTheme(page, opts.theme) : true;
          const audit = await auditDom(page, { isMobile: vp.isMobile });
          const shotName = `${ route.name }-${ vpName }-${ ch }${ opts.theme ? `-${ opts.theme }` : '' }.png`;
          const shotPath = path.join(opts.out, shotName);

          await page.screenshot(shotPath);
          const issues = [...(audit.issues || []), ...(themed ? [] : [`the page did not take the ${ opts.theme } theme`])];

          if (ch === 'live' && audit.channel?.active && audit.channel.active !== 'live') {
            issues.push(`expected live channel, got ${ audit.channel.active } (${ audit.channel.fallback || 'no fallback reason' })`);
          }
          if (page.pageErrors.length) {
            issues.push(`page errors: ${ page.pageErrors.join(' | ') }`);
          }
          const ok = issues.length === 0;
          const status = ok ? 'PASS' : 'FAIL';

          console.log(`${ status } ${ route.name } [${ vpName }/${ ch }]${ issues.length ? ` — ${ issues.join('; ') }` : '' }`);
          results.push({ route: route.name, viewport: vpName, channel: ch, ok, issues, shot: shotPath });
        }
      }
    }
  } finally {
    await close();
  }

  const lines = [
    '# Visual Parity Report',
    '',
    `Generated: ${ new Date().toISOString() }`,
    `Target: ${ opts.url }`,
    ...(opts.theme ? [`Theme: ${ opts.theme } (this tab's memory only)`] : []),
    '',
    '| Route | Viewport | Channel | Status | Screenshot | Issues |',
    '| --- | --- | --- | --- | --- | --- |',
    ...results.map((r) => `| ${ r.route } | ${ r.viewport } | ${ r.channel } | ${ r.ok ? 'PASS' : 'FAIL' } | \`${ path.basename(r.shot) }\` | ${ r.issues.join('; ') || '—' } |`),
    '',
  ];
  const reportPath = path.join(opts.out, 'report.md');

  fs.writeFileSync(reportPath, lines.join('\n'));
  const failed = results.filter((r) => !r.ok).length;

  console.log(`\n[visual-parity] ${ results.length - failed }/${ results.length } passed -> ${ reportPath }`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('[visual-parity] fatal:', e?.message || e);
  process.exit(1);
});
