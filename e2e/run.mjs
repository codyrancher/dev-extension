#!/usr/bin/env node
// Standard-mode E2E & presentation video runner for the Dev extension.
//
// Usage:
//   node e2e/run.mjs [--url https://...] [--token ...] [--password ...] [--channel live]
//                    [--spec 01-shell-nav] [--mobile] [--record] [--out e2e/artifacts/run]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openCdpBrowser } from './lib/cdp-driver.mjs';
import { authenticateRancher } from './lib/rancher-auth.mjs';
import { holdPreferenceWrites } from './lib/hold-prefs.mjs';
import { writeReport } from './lib/report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SPECS_DIR = path.join(here, 'specs');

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

function parseArgs(argv) {
  const env = loadRancherEnv();
  const opts = {
    url:      process.env.RANCHER_URL || env.RANCHER_URL || '',
    token:    process.env.RANCHER_TOKEN || env.RANCHER_TOKEN || '',
    username: process.env.RANCHER_USER || 'admin',
    password: process.env.RANCHER_PASSWORD || '',
    cdp:      process.env.E2E_CDP || '',
    channel:  '',
    spec:     '',
    mobile:   false,
    record:   false,
    out:      path.join(here, 'artifacts', new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)),
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];

    if (a === '--url') { opts.url = argv[++i]; } else if (a === '--token') { opts.token = argv[++i]; } else if (a === '--username') { opts.username = argv[++i]; } else if (a === '--password') { opts.password = argv[++i]; } else if (a === '--cdp') { opts.cdp = argv[++i]; } else if (a === '--channel') { opts.channel = argv[++i]; } else if (a === '--spec') { opts.spec = argv[++i]; } else if (a === '--out') { opts.out = path.resolve(argv[++i]); } else if (a === '--mobile') { opts.mobile = true; } else if (a === '--record') { opts.record = true; } else if (a === '--help' || a === '-h') {
      console.log('Usage: node e2e/run.mjs [--url URL] [--token TOK | --password PASS] [--channel live] [--spec NAME] [--mobile] [--record] [--out DIR]');
      process.exit(0);
    }
  }

  return opts;
}

export async function runSuite(opts) {
  if (!opts.url) {
    throw new Error('No Rancher URL provided (pass --url or set RANCHER_URL / ~/.rancher/env)');
  }
  const files = fs.readdirSync(SPECS_DIR)
    .filter((f) => f.endsWith('.mjs'))
    .sort()
    .filter((f) => !opts.spec || f.includes(opts.spec));

  if (!files.length) {
    throw new Error(`No matching E2E specs for "${ opts.spec }"`);
  }

  const startedAt = new Date().toISOString();
  const { page, close } = await openCdpBrowser({ cdpUrl: opts.cdp, width: 1440, height: 900 });
  const results = [];
  // Rancher saves the whole userpreferences document on every fresh load; held here so a run never moves
  // where the person lands after login.
  const heldPrefs = await holdPreferenceWrites(page);

  try {
    console.log(`[e2e] authenticating against ${ opts.url } (channel=${ opts.channel || 'release' })...`);
    await authenticateRancher(page, {
      baseUrl:  opts.url,
      token:    opts.token,
      username: opts.username,
      password: opts.password,
    });

    for (const file of files) {
      const mod = await import(path.join(SPECS_DIR, file));
      const specName = mod.name || file.replace(/\.mjs$/, '');
      const t0 = Date.now();
      const screenshots = [];
      const videos = [];

      page.pageErrors.length = 0;
      const videoPath = opts.record ? path.join(opts.out, 'videos', `${ specName }.webm`) : '';

      if (opts.record) {
        await page.startRecording(videoPath);
      }

      const ctx = {
        page,
        baseUrl: opts.url,
        channel: opts.channel,
        record:  opts.record,
        mobile:  opts.mobile,
        step:    async(label) => {
          console.log(`  [${ specName }] ${ label }`);
          if (opts.record) {
            await page.caption(label);
          }
        },
        snap: async(label) => {
          const p = path.join(opts.out, 'screenshots', `${ label }.png`);

          await page.screenshot(p);
          screenshots.push(p);

          return p;
        },
      };

      try {
        const notes = await mod.run(ctx);

        if (opts.record) {
          await page.caption('');
          const saved = await page.stopRecording();

          if (saved) {
            videos.push(saved);
          }
        }
        if (page.pageErrors.length) {
          throw new Error(`Uncaught page error(s): ${ page.pageErrors.join(' | ') }`);
        }
        const durationMs = Date.now() - t0;

        console.log(`PASS ${ specName } (${ (durationMs / 1000).toFixed(1) }s) — ${ notes || 'ok' }`);
        results.push({ name: specName, ok: true, durationMs, notes, screenshots, videos });
      } catch (e) {
        await page.screenshot(path.join(opts.out, 'screenshots', `${ specName }-FAILED.png`)).catch(() => {});
        if (opts.record) {
          await page.stopRecording().catch(() => {});
        }
        const durationMs = Date.now() - t0;
        const error = String(e?.message || e);

        console.error(`FAIL ${ specName } (${ (durationMs / 1000).toFixed(1) }s) — ${ error }`);
        results.push({ name: specName, ok: false, durationMs, error, screenshots, videos });
      }
    }
  } finally {
    console.log(`[e2e] preference writes held in the tab (never sent): ${ heldPrefs.length }`);
    await close();
  }

  const summary = writeReport(opts.out, {
    target: opts.url, channel: opts.channel, results, startedAt,
  });

  console.log(`\n[e2e] ${ summary.passed }/${ summary.total } passed -> ${ path.join(opts.out, 'report.md') }`);

  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));

  runSuite(opts).then((s) => process.exit(s.failed ? 1 : 0)).catch((e) => {
    console.error('[e2e] fatal:', e?.message || e);
    process.exit(1);
  });
}
