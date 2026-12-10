// Multi-user phase 2, P2.0 (phase2-plan.md 5.2): the phase 2 seeds of scripts/mu-seed.sh (p2, p2-c, p2-c-confluence and
// p2-show). What is held: every value they write that could pass for a credential is FAKE, Jira and Confluence point at
// hosts that cannot resolve (unset, they are SUSE's servers, and the per-person poll would send a FAKE token there on
// every tick), and what they apply is labeled, so `clean` and a reader can find it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SEED = path.join(here, '..', '..', '..', 'scripts', 'mu-seed.sh');
const sh = fs.readFileSync(SEED, 'utf8');
// The phase 2 part: from its first function to the dispatch.
const p2 = sh.slice(sh.indexOf('\np2_d()'), sh.indexOf('\ncase "$WHAT"'));

test('the usage lists the phase 2 seeds', () => {
  const usage = spawnSync('bash', [SEED], { encoding: 'utf8' });

  assert.equal(usage.status, 2);
  for (const what of ['p2', 'p2-c', 'p2-c-confluence', 'p2-show']) {
    assert.match(usage.stderr, new RegExp(`^  ${ what } +[a-z]`, 'm'), what);
  }
  for (const what of ['p2', 'p2-c', 'p2-c-confluence', 'p2-show']) {
    assert.match(sh, new RegExp(`^  ${ what }\\) `, 'm'), what);
  }
});

test('every token the phase 2 seeds write is FAKE', () => {
  assert.ok(p2.length > 1000, 'the phase 2 part is found');
  const tokens = [
    ...p2.matchAll(/\b([A-Z]+_(?:TOKEN|API_KEY))\\?"?\s*[:=]\s*\\?"?([^\s"\\,}]+)/g),
    ...p2.matchAll(/store_key \S+ \S+ ([A-Z]+_(?:TOKEN|API_KEY)) (\S+)/g),
  ];

  assert.ok(tokens.length >= 4, `JIRA_TOKEN for B and C, CONFLUENCE_TOKEN for A and C: ${ tokens.length }`);
  for (const [line, , value] of tokens) {
    assert.match(value, /^FAKE-p2-/, line);
  }
});

test('Jira and Confluence point at .invalid hosts, and no seed names a real host or an address', () => {
  assert.match(p2, /jiraBase: "https:\/\/[a-z0-9.-]+\.invalid"/);
  assert.match(p2, /confluenceBase: "https:\/\/[a-z0-9.-]+\.invalid"/);
  assert.doesNotMatch(p2, /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/, 'no IPv4 address');
  for (const m of p2.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
    assert.match(m[1], /\.invalid$|\.svc$|\.svc\.cluster\.local$|^dev-api/, m[0]);
  }
});

test('what the phase 2 seeds apply or label is marked wb.test/seed', () => {
  for (const doc of p2.split(/<<EOF$/m).slice(1).map((d) => d.slice(0, d.indexOf('\nEOF')))) {
    assert.match(doc, /\$LABEL: p2|wb\.test\/seed/, doc.slice(0, 80));
  }
  assert.match(p2, /annotate --overwrite deploy\/dev-api "\$LABEL=p2-DEV_SECRET_OWNER"/, 'the env the seed adds is marked on the Deployment');
  assert.match(p2, /wb\.test\/seed.*p2|\$LABEL.*p2/, 'automations are labeled');
});
