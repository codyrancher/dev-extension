// ui-aggregator-api's source goes into its ConfigMap the way dev-api's and external-services-api's do:
// the page PUTs it through Rancher's proxy, which refuses a request body over 1 MiB with a 500, and a
// write that fails is a release that never runs (api.ts, ensureSourceConfigMap). It is held far under
// that on purpose: this process should stay small and boring, since every change to it rolls it and a
// process that does not come up stalls namespace deletion on the cluster (agents/docs/data-model/
// refactor-plan.md, "Step C"). A step that needs more than this budget should say why.
//
// 60 KB until step C4a, which raised it to 70 KB: C4a adds the one resource every page write to dev-api
// goes through (the allowlist of those writes, which is data, the forwarding with its rules for what
// may be sent again, and the route), about 10 KB, and took the process to 63.4 KB. The 6.6 KB left is
// less than any earlier sub-step added, so the next one (C4b's impersonated writes) argues its own.
//
// 80 KB since step C4b, which adds 14.8 KB and took the process to 78.2 KB: the five writes it makes as
// the caller (6.2 KB, from 0.65 KB for one annotation to 1.9 KB for a person's secret store with its
// owner check and its create), the checks every one shares and the one function their calls go through
// with the table and the path (5.3 KB), the route (0.9 KB), the owner rule the page shares (0.7 KB), and
// the discovery entries, the names and /status keeping a store's owner out of it (1.8 KB). Nothing
// smaller would hold them: the bodies are built here field by field on purpose, which is what costs.
// The 1.8 KB left is less than any of C4b's resources but the smallest, so C5 argues its own.
//
// 92 KB since step C5, which adds 13.1 KB and took the process to 91.3 KB: the page's four streams as one
// pass-through. The stream module (6.1 KB: the four kinds and their routes, the path and the refusals
// made before dev-api is asked, 1.9 KB; the upgrade's pipe, which writes dev-api's answer back as it came
// and joins the two connections, 2.4 KB; the event stream passed on as it arrives, 1.4 KB), the client's
// `open`, which carries the token and the caller on an upgrade or a GET and says which failures never
// reached dev-api (3.8 KB, the same rules as a write's), the upgrade listener with its front-proxy check
// shared with requests and the counting (1.6 KB), the plain-GET route (0.5 KB), and discovery, the names,
// /status and JSON's escaping (1.1 KB). Nothing is decoded or re-encoded, so there is no WebSocket code
// here at all; what costs is saying no before dev-api is asked, and saying which no it was, since the page
// falls back on two of them and must not on the rest. 0.7 KB is left: the next step argues its own.
//
// 96 KB since multi-user's phase 1 (designs/multi-user/phase1-plan.md, decision 6), which found the process
// at 91,968 bytes, 32 under the budget. Phase 1 makes dev-api refuse a caller it cannot prove, and the page
// can only be proven when its reads come through here as the person, the way its writes and streams already
// do: so a dev-api GET stops being answered 405 and is passed through by the streams' own GET, with the
// request headers a byte read needs and the answer's headers sent back (P1.3, about 0.8 KB). The later steps'
// new page writes (the migrations' plan, apply and restore from Settings among them) each cost an allowlist
// entry here, which step C4's test insists on. Nothing could come out to pay for them: what this process
// holds is the allowlist, which is data, and the checks that say no before dev-api is asked. Each step
// records what it adds in tests/mu-p1-sizes/, and the older steps' tests measure that out as they do for
// everything after Phase 5b, so this file is the one budget. About 3 KB is left once P1.3 lands.
//
// Multi-user's phase 2 left it at 95,844, 156 under. Phase 3's P3.5 deleted the person's secret store writer, which
// dev-api's PATCH /me/secrets had replaced, before adding anything: 92,823, 3,177 under (tests/mu-p3-sizes/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const generated = fs.readFileSync(path.join(here, '..', 'ui-aggregator-api.generated.ts'), 'utf8');
const source = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));

/** What ui-aggregator-api may ship as, as the PUT carries it. */
const UI_AGG_BUDGET = 96_000;

test('the shipped ui-aggregator-api, as the PUT carries it, is under its budget', () => {
  const asSent = JSON.stringify({ 'server.mjs': source, version: '0.0.0' }).length;

  assert.ok(asSent < UI_AGG_BUDGET, `${ asSent } bytes as JSON; the budget is ${ UI_AGG_BUDGET } and the proxy refuses 1048576`);
});

test('the shipped ui-aggregator-api carries no comments, no import of its own modules, and still runs as a module', () => {
  assert.doesNotMatch(source, /^\s*\/\/ /m, 'a line comment survived');
  assert.doesNotMatch(source, /^\s*\/\*\*/m, 'a doc comment survived');
  assert.doesNotMatch(source, /from '\.\//, 'every module of its own is inlined');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shipped-agg-')), 'server.mjs');

  fs.writeFileSync(file, source);
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });

  fs.rmSync(path.dirname(file), { recursive: true, force: true });
  assert.equal(check.status, 0, check.stderr);
});

test('the committed bundle is what the generator writes from the source', () => {
  const check = spawnSync(process.execPath, [path.join(here, '..', '..', '..', 'scripts', 'gen-ui-aggregator-api.mjs'), '--check'], { encoding: 'utf8' });

  assert.equal(check.status, 0, 'ui-aggregator-api.generated.ts is stale: run node scripts/gen-ui-aggregator-api.mjs');
});
