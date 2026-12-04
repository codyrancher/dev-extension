#!/usr/bin/env node
// The Releases page's dates memory, seeded once from the release console (2026-12-04). The planning page drops a
// release's table once its month is past, and the console's releases.json still holds v2.15.0 to v2.16.0, which the
// page no longer lists. This copies each release's dates, label and versions into the `console` key of
// dev-system/dev-releases, where GET /releases hands them to the page as "from an earlier read". It keeps the
// planning notes too, as the page shows them, and nothing else: no Confluence address, none of the console's facts
// (the page reads tags and images itself).
//
//   node scripts/releases-seed.mjs <releases.json>                       prints the ConfigMap patch it would make
//   node scripts/releases-seed.mjs <releases.json> --apply               makes it, through $RANCHER_URL as $RANCHER_TOKEN's owner
//   node scripts/releases-seed.mjs <releases.json> --apply --replace     makes it again over the one there
//
// --apply refuses when the key is already there: the seed is made once, and the memory dev-api keeps from then on
// is the page's own. --replace is for a seed that kept too little (the first one dropped the notes); it touches only
// the `console` key.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const VERSION = /^v\d+\.\d+\.(\d+|x)$/;

/** How many notes a release keeps, and how long each may be: releases-model.mjs's limits. */
const NOTES = { count: 12, length: 300 };

/**
 * The console's releases, cut to what the page shows: `{ at, releases: [{ version, label, month, dates, versions,
 * notes }] }`.
 */
export function releasesSeedFrom(doc) {
  const releases = (doc?.releases || []).filter((r) => VERSION.test(r?.version || '')).map((r) => ({
    version:  r.version,
    label:    String(r.label || '').slice(0, 100),
    month:    String(r.month || '').slice(0, 60),
    dates:    Object.fromEntries(Object.entries(r.dates || {}).filter(([k, v]) => /^[a-zA-Z]+$/.test(k) && DATE.test(String(v)))),
    versions: (r.versions || []).filter((v) => VERSION.test(v?.version || '')).map((v) => ({ version: v.version, category: String(v.category || '').slice(0, 100) })),
    notes:    (Array.isArray(r.notes) ? r.notes : []).filter((n) => typeof n === 'string' && n.trim()).slice(0, NOTES.count).map((n) => n.trim().slice(0, NOTES.length)),
  }));

  return { at: String(doc?.generatedAt || ''), source: 'release console', releases };
}

async function apply(seed, replace) {
  const base = `${ process.env.RANCHER_URL }/k8s/clusters/local/api/v1/namespaces/dev-system/configmaps`;
  const headers = { authorization: `Bearer ${ process.env.RANCHER_TOKEN }`, 'content-type': 'application/json' };
  const now = await fetch(`${ base }/dev-releases`, { headers });
  const doc = await now.json().catch(() => null);

  if (now.ok && doc?.data?.console && !replace) {
    throw new Error('dev-system/dev-releases already has its console seed; it is made once (--replace makes it again).');
  }
  const data = { console: JSON.stringify(seed) };
  const made = now.status === 404
    ? await fetch(base, {
      method: 'POST', headers, body: JSON.stringify({ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'dev-releases', namespace: 'dev-system', labels: { 'dev.rancher.io/kind': 'releases' } }, data }),
    })
    : await fetch(`${ base }/dev-releases`, { method: 'PATCH', headers: { ...headers, 'content-type': 'application/merge-patch+json' }, body: JSON.stringify({ data }) });

  // Read the body either way: one left unread holds its connection open, and node with it.
  const said = await made.text();

  if (!made.ok) {
    throw new Error(`Rancher answered ${ made.status }: ${ said.slice(0, 300) }`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const file = process.argv[2];

  if (!file) {
    console.error('usage: node scripts/releases-seed.mjs <releases.json> [--apply [--replace]]');
    process.exit(2);
  }
  const seed = releasesSeedFrom(JSON.parse(fs.readFileSync(file, 'utf8')));

  if (process.argv.includes('--apply')) {
    apply(seed, process.argv.includes('--replace')).then(() => console.log(`seeded ${ seed.releases.length } releases`), (e) => {
      console.error(e.message);
      process.exit(1);
    });
  } else {
    console.log(JSON.stringify({ data: { console: JSON.stringify(seed) } }));
  }
}
