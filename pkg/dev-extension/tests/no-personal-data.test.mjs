// Nothing in this repository names, points at or depends on one person: no login, name, email, domain,
// Rancher id, cloud account, instance, address or credential, in any tracked file. The rules are
// personal-data-guard.mjs's; the identifiers are digests (personal-data-digests.json), never text; and an
// exception is an entry of personal-data-allowlist.json with a reason, which fails here once it excuses nothing.
//
// The examples below that must fail are put together at run time, so this file never holds one whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  check, scanText, scanRepo, compileIdentifiers, loadDigests, loadAllowlist, entryFor, applyAllowlist, allowlistProblems,
  formatHit, lineDigest, SHAPES, ALLOWLIST_MAX, REASON_MIN, REPO_ROOT,
} from './personal-data-guard.mjs';

const GUARD = fileURLToPath(new URL('./personal-data-guard.mjs', import.meta.url));
const DIGESTS = loadDigests();
const SALT = DIGESTS.salt;

/** A made-up identifier nobody has, and a guard that knows only it. */
const SYNTHETIC = 'zqvorblatt';
const synthetic = (edge = 'part') => compileIdentifiers({ salt: SALT, identifiers: [entryFor(SYNTHETIC, SALT, { label: 'synthetic login', edge })] });
const hitsOf = (text, compiled = synthetic()) => scanText(text, { compiled });
const random = (n, alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz') => [...crypto.randomBytes(n)].map((b) => alphabet[b % alphabet.length]).join('');
const hex = (n) => crypto.randomBytes(n).toString('hex').slice(0, n);

test('the repository: no hit outside the allowlist, and every allowlist entry still excuses something', () => {
  const started = Date.now();
  const { remaining, problems } = check();

  for (const e of loadAllowlist()) {
    // Printed every run, so an exception is never out of sight.
    console.log(`allowlisted: ${ e.file } (${ e.rule }): ${ e.reason }`);
  }
  assert.deepEqual(remaining.map(formatHit), []);
  assert.deepEqual(problems, []);
  assert.ok(Date.now() - started < 10_000, `the scan took ${ Date.now() - started } ms`);
});

test('the digests file holds digests, never the identifiers', () => {
  const doc = JSON.parse(fs.readFileSync(new URL('./personal-data-digests.json', import.meta.url), 'utf8'));

  assert.match(doc.salt, /^[0-9a-f]{32}$/);
  assert.ok(doc.identifiers.length >= 30);
  for (const e of doc.identifiers) {
    assert.deepEqual(Object.keys(e).sort(), ['digest', 'edge', 'label', 'len', 'pre']);
    assert.match(e.digest, /^[0-9a-f]{64}$/);
    assert.ok(['part', 'alnum', 'digit'].includes(e.edge));
    assert.ok(Number.isInteger(e.len) && e.len >= 3 && Number.isInteger(e.pre));
  }
});

test('an identifier is found alone, inside a longer word, in mixed case, in an email and in a host name', () => {
  for (const text of [
    `owner: ${ SYNTHETIC }`,
    `const x = 'pre${ SYNTHETIC }post';`,
    'Mixed case: ZqVoRbLaTt here',
    `mail ${ SYNTHETIC }@example.com`,
    `https://rancher.${ SYNTHETIC }.example.net/dashboard`,
    `${ SYNTHETIC }/dev-extension`,
  ]) {
    assert.deepEqual(hitsOf(text).map((h) => h.rule), ['synthetic login'], text);
  }
  assert.deepEqual(hitsOf('nothing to see: zqvorbla tt, zq-vorblatt'), []);
});

test('a whole-word identifier is found as a word and not inside one; a numeric one not inside a longer number', () => {
  const word = synthetic('alnum');

  assert.equal(hitsOf(`instance ${ SYNTHETIC }.`, word).length, 1);
  assert.equal(hitsOf(`instances ${ SYNTHETIC }s and x${ SYNTHETIC }`, word).length, 0);

  const id = '480712395';
  const digits = compileIdentifiers({ salt: SALT, identifiers: [entryFor(id, SALT, { label: 'synthetic id', edge: 'digit' })] });

  assert.equal(hitsOf(`github_user://${ id }`, digits).length, 1);
  assert.equal(hitsOf(`1${ id }0`, digits).length, 0);
});

test('a hit says where and which rule, never the text it matched', () => {
  const [hit] = hitsOf(`line one\nlogin = "${ SYNTHETIC }"\n`);
  const said = formatHit({ ...hit, file: 'pkg/x.mjs' });

  assert.equal(said, 'pkg/x.mjs:2: synthetic login');
  assert.ok(!said.toLowerCase().includes(SYNTHETIC));
});

test('no directory is exempt, and a generated file\'s packed payload is read too', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  const packed = zlib.gzipSync(Buffer.from(`const owner = '${ SYNTHETIC }';\n`.repeat(3))).toString('base64');

  write('pkg/dev-extension/tests/fixture.test.mjs', `const me = '${ SYNTHETIC }';\n`);
  write('docs/notes.md', `Asked ${ SYNTHETIC } about it.\n`);
  write('pkg/dev-extension/thing.generated.ts', `export const THING_PAYLOAD = "${ packed }";\n`);
  write('yarn.lock', 'integrity sha512-AbCdEf0123456789AbCdEf0123456789AbCdEf0123456789==\n');
  write('binary.png', Buffer.concat([Buffer.from([0x89, 0x50, 0x00]), Buffer.from(SYNTHETIC)]));

  try {
    const hits = scanRepo({
      root, compiled: synthetic(), files: ['pkg/dev-extension/tests/fixture.test.mjs', 'docs/notes.md', 'pkg/dev-extension/thing.generated.ts', 'yarn.lock', 'binary.png'],
    });

    assert.deepEqual(hits.map((h) => `${ h.file }:${ h.line }${ h.decoded ? ' decoded' : '' }`).sort(), [
      'docs/notes.md:1',
      'pkg/dev-extension/tests/fixture.test.mjs:1',
      'pkg/dev-extension/thing.generated.ts:1 decoded',
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('each credential, address and organization shape: one example fails, its stand-in passes', () => {
  const cases = {
    'github-token':    [`token: '${ 'gh' }p_${ random(36) }'`, "token: 'ghp_0123456789abcdefABCDEF'"],
    'aws-key':         [`key ${ 'AK' }IA${ random(16, 'ABCDEFGHJKLMNPQRSTUVWXYZ234567') }`, 'key AKIAIOSFODNN7EXAMPLE'],
    'anthropic-key':   [`${ 'sk-' }ant-api03-${ random(40) }`, 'sk-ant-example-0123456789abcdef'],
    'slack-token':     [`${ 'xo' }xb-${ random(24) }`, 'xoxb-xxxxxxxxxxxxxxxx'],
    'figma-token':     [`${ 'fig' }d_${ random(30) }`, 'figd_example0123456789abc'],
    'atlassian-token': [`${ 'ATA' }TT${ random(40) }`, 'ATATTexample0123456789abcdef'],
    'gitlab-token':    [`${ 'glp' }at-${ random(20) }`, 'glpat-xxxxxxxxxxxxxxxxxxxx'],
    'rancher-token':   [`${ 'token' }-ab3kq:${ random(54, 'bcdfghjklmnpqrstvwxz') }`, `token-abcde:${ '0123456789'.repeat(5) }`],
    'private-key':     [`-----BEGIN ${ 'RSA PRIVATE' } KEY-----`, '-----BEGIN CERTIFICATE-----'],
    'secret-hex':      [`clientSecret: "${ hex(40) }"`, `commitSha: "${ hex(40) }"`],
    'oauth-client-id': [`clientId: '${ 'Ov2' }3li${ random(14) }'`, "clientId: 'Ov23exampleABCDEFGHI'"],
    email:             [`write to someone@${ 'corp' }mail.com`, 'write to octocat@example.com or https://someone:tok@github.com/x'],
    ipv4:              [`server ${ [35, 7, 9, 21].join('.') }`, 'nets 203.0.113.10, 10.0.0.1, 8.8.8.8, oid 1.3.6.1.4.1.311, p:1.0.1.0, v1.2.3.4'],
    'aws-resource-id': [`vpcId: 'vpc-${ hex(17) }'`, "vpcId: 'vpc-0123456789abcdef0'"],
    'aws-account-id':  [`arn:aws:iam::${ [...crypto.randomBytes(12)].map((b) => b % 10).join('') }:role/x`, 'Owner: 099720109477'],
    'org-host':        [`https://jira${ '.suse' }.com/browse/X-1`, 'https://jira.example.com/browse/X-1'],
    'org-vpn':         [`the ${ 'Infra' }VPN profile`, 'the VPN profile'],
    'org-network':     [`route ${ '10' }.115.0.0`, 'route 10.11.5.0'],
    'org-id':          [`github_org://${ '934' }3010`, 'github_org://93430101'],
    'org-jira-field':  [`customfield_${ '239' }00`, 'customfield_10001'],
  };

  assert.deepEqual(Object.keys(cases).sort(), SHAPES.map((s) => s.id).sort(), 'every shape has its two examples');
  for (const [id, [bad, good]] of Object.entries(cases)) {
    assert.deepEqual(hitsOf(bad).map((h) => h.rule), [id], `${ id } fails`);
    assert.deepEqual(hitsOf(good).filter((h) => h.rule === id), [], `${ id }'s stand-in passes`);
  }
});

test('the allowlist: an entry that excuses nothing fails, a short reason fails, a ninth entry fails', () => {
  const reason = 'A reason long enough to say why this one is allowed.';
  const hits = [{
    file: 'a.mjs', line: 1, rule: 'synthetic login', set: 1, text: 'x',
  }];
  const used = { file: 'a.mjs', rule: 'synthetic login', line: lineDigest('x', SALT), reason };

  assert.deepEqual(applyAllowlist(hits, [used], SALT), { remaining: [], problems: [] });

  const unused = applyAllowlist(hits, [used, { ...used, file: 'b.mjs' }], SALT);

  assert.equal(unused.problems.length, 1);
  assert.match(unused.problems[0], /matches nothing/);

  assert.ok(REASON_MIN >= 20);
  assert.match(allowlistProblems([{ ...used, reason: 'too short' }]).join(), /reason of at least 20/);
  assert.match(allowlistProblems([{ ...used, line: undefined }]).join(), /exactly one of a line digest and a count/);

  const tooMany = Array.from({ length: ALLOWLIST_MAX + 1 }, (_, i) => ({ ...used, file: `f${ i }.mjs` }));

  assert.equal(ALLOWLIST_MAX, 10);
  assert.match(allowlistProblems(tooMany).join(), /at most 10/);
  assert.deepEqual(applyAllowlist(hits, tooMany, SALT).remaining, hits, 'an allowlist with problems excuses nothing');

  const counted = { file: 'a.mjs', rule: 'synthetic login', count: 2, reason };

  assert.equal(applyAllowlist(hits, [counted], SALT).remaining.length, 1, 'a count is exact');
});

test('a planted identifier fails the check at its file and line, without saying it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-plant-'));

  try {
    fs.writeFileSync(path.join(root, 'clean.md'), 'nothing here\n');
    fs.writeFileSync(path.join(root, 'planted.md'), `one\ntwo ${ SYNTHETIC }\n`);
    const digests = { salt: SALT, identifiers: [entryFor(SYNTHETIC, SALT, { label: 'github login' })] };
    const { remaining } = check({
      root, digests, allowlist: [], files: ['clean.md', 'planted.md'],
    });

    assert.deepEqual(remaining.map(formatHit), ['planted.md:2: github login']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('--stdin checks a commit message or a pull request body the same way, and --digest prints an entry', () => {
  const run = (args, input) => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [GUARD, ...args], { input, encoding: 'utf8', cwd: REPO_ROOT }) };
    } catch (e) {
      return { code: e.status, out: String(e.stdout || '') };
    }
  };

  assert.equal(run(['--stdin'], 'dev-extension: settings instead of literals\n\nNothing personal.\n').code, 0);
  const planted = run(['--stdin'], `Fixes it\n\nReviewed with someone@${ 'corp' }mail.com\n`);

  assert.equal(planted.code, 1);
  assert.equal(planted.out.trim(), '<stdin>:3: email address');

  const entry = JSON.parse(run(['--digest', '--label', 'synthetic login'], SYNTHETIC).out);

  assert.deepEqual(entry, entryFor(SYNTHETIC, SALT, { label: 'synthetic login' }));
});

test('a payload that decodes is scanned for what it says, not for what its encoded letters spell (2026-12-01)', () => {
  const name = 'zqvorbla';
  const compiled = compileIdentifiers({ salt: SALT, identifiers: [entryFor(name, SALT, { label: 'synthetic first name', edge: 'part' })] });
  // Six bytes whose base64 is exactly the name, after a prefix of a multiple of three bytes: the run spells it.
  const spelled = Buffer.from(name, 'base64');
  const prefix = Buffer.from('Plain words for a payload, 1234567890 ABC xyz!!'.padEnd(48, '.'));
  const run = Buffer.concat([prefix, spelled, Buffer.from(' and more plain words after it, 42.')]).toString('base64');

  assert.ok(run.includes(name), 'the encoded letters spell it');
  assert.deepEqual(scanText(`export const P = "${ run }";\n`, { compiled }), [], 'not a hit: the decoded text does not hold it');
  const says = Buffer.from(`${ prefix.toString() } written as ${ name } in the text itself, 2026.`).toString('base64');
  const hits = scanText(`export const P = "${ says }";\n`, { compiled });

  assert.deepEqual(hits.map((h) => [h.rule, h.decoded]), [['synthetic first name', true]], 'what it decodes to is still read');
});
