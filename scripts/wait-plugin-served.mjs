#!/usr/bin/env node
// Wait until the plugin site serves a version's bundle, so that the catalog never lists a version whose files are not
// there yet (lap 5's R1). A promotion pushes the `plugin` branch first, and GitHub Pages takes a minute or more to deploy
// it; the `charts` push waits for this (pkg/dev-extension/CLAUDE.md, "Promotion to the public site").
//
//   node scripts/wait-plugin-served.mjs --base <plugin base> --version <v> [--package dev-extension] [--timeout 600]
//
// It asks for the version's files.txt and its entry script at the addresses the chart's endpoint names, every ten
// seconds, until both answer 200 and the script's content type is JavaScript, and exits 0. A script answered with any
// other content type exits 1 at once: Rancher proxies the plugin's files from the endpoint until it has cached them, and
// a browser refuses to run a script served as text/plain with `x-content-type-options: nosniff`, which is how
// raw.githubusercontent.com serves it; waiting does not change how a host types its files. After --timeout seconds it
// gives up, exits 1 and says what each address last answered.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The content types a browser runs a script with, behind `nosniff` as well. */
export const WAIT_PLUGIN_SCRIPT_TYPE = /^(application|text)\/javascript\s*(;|$)/i;

/** The two addresses a version's bundle is checked at, under `base` as the chart's endpoint names them. */
export function waitPluginUrls(base = '', version = '', pkg = 'dev-extension') {
  const at = `${ String(base).replace(/\/+$/, '') }/extensions/${ pkg }/${ version }`;

  return { list: `${ at }/files.txt`, script: `${ at }/plugin/${ pkg }-${ version }.umd.min.js` };
}

/**
 * `{ ok, why }` once both addresses answer 200 and the script is served as JavaScript, at once for a script served as
 * anything else, or after `timeoutMs`. `fetchImpl`, `sleep` and `now` are the test's to replace; `say` hears each
 * change in what the two answer.
 */
export async function waitPluginServed({
  base = '', version = '', pkg = 'dev-extension', timeoutMs = 600_000, intervalMs = 10_000, fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now, say = () => {},
} = {}) {
  const urls = waitPluginUrls(base, version, pkg);
  const started = now();
  const ask = async(url) => {
    try {
      const r = await fetchImpl(url, { method: 'HEAD', redirect: 'follow' });

      return { status: r.status, type: r.headers.get('content-type') || '' };
    } catch (e) {
      return { status: 0, type: '', error: String(e?.message || e) };
    }
  };
  const answer = (a) => (a.status ? String(a.status) : `no answer (${ a.error })`);
  let said = '';

  for (;;) {
    const list = await ask(urls.list);
    const script = await ask(urls.script);
    const line = `files.txt ${ answer(list) }, script ${ answer(script) }${ script.type ? ` (${ script.type })` : '' }`;
    const waited = Math.round((now() - started) / 1000);

    if (script.status === 200 && !WAIT_PLUGIN_SCRIPT_TYPE.test(script.type)) {
      return { ok: false, why: `${ urls.script } is served as "${ script.type || 'no content type' }", which a browser will not run as a script` };
    }
    if (list.status === 200 && script.status === 200) {
      return { ok: true, why: `${ urls.script } is served as ${ script.type } (${ waited } s)` };
    }
    if (now() - started >= timeoutMs) {
      return { ok: false, why: `gave up after ${ waited } s: ${ line }` };
    }
    if (line !== said) {
      say(`waiting for ${ version } at ${ base }: ${ line }`);
      said = line;
    }
    await sleep(Math.min(intervalMs, Math.max(0, timeoutMs - (now() - started))));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]] : acc), []));
  const base = String(args.base === true ? '' : (args.base || ''));
  const version = String(args.version === true ? '' : (args.version || ''));
  const pkg = String(args.package === true ? '' : (args.package || 'dev-extension'));
  const timeout = Number(args.timeout || 600);

  if (!/^https:\/\//.test(base) || !/^\d+\.\d+\.\d+$/.test(version) || !/^[A-Za-z0-9._-]+$/.test(pkg) || !(timeout > 0)) {
    console.error('usage: wait-plugin-served.mjs --base <https plugin base> --version <v> [--package dev-extension] [--timeout 600]');
    process.exit(2);
  }
  const result = await waitPluginServed({
    base, version, pkg, timeoutMs: timeout * 1000, say: (l) => console.log(l),
  });

  console[result.ok ? 'log' : 'error'](`${ result.ok ? 'served' : 'not served, so the catalog must not list it yet' }: ${ result.why }`);
  process.exitCode = result.ok ? 0 : 1;
}
