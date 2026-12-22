// Multi-user phase 2, P2.14 and P2.15 (builder D): the agent pod's seed reads its own person's store, by name. GET
// $API/me says whose the pod is; `moved` with `secrets` is `dev-u-<id>/secrets`, and in R2 nothing else is read: no
// store before the move, never `dev-system/dev-secrets-<owner>` (seed/agent/person-store.mjs). The Figma wrapper, its refresher and rancher-ec2.mjs read through it, the guide
// writes a person's own My Work layout through dev-api, and nothing boot.sh runs changes, so the pod does not roll.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { personStorePlace, personStoreValue, personStoreData } from '../seed/agent/person-store.mjs';
import { savedAwsNetwork } from '../seed/agent/rancher-ec2.mjs';
import { renderSessionTemplate, sessionTemplateValues } from '../seed/agent/session-render.mjs';

const PKG = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const A = { id: 'u-aaaaa', owner: 'local---u-aaaaa' };
const B = { id: 'u-bbbbb', owner: 'local---u-bbbbb' };
const LEGACY_ME = {
  owner: A.owner, userId: A.id, name: 'A', agentPod: 'dev-agents/agent', moved: [], legacy: true,
};
const MOVED_ME = { ...LEGACY_ME, moved: ['secrets'], legacy: undefined };

/** A TypeScript file's template literal `export const <name> = \`...\`;`, as the string it is at run time. */
function templateOf(source, name) {
  const start = source.indexOf(`export const ${ name } = \``);
  const end = source.indexOf('`;\n', start);

  assert.ok(start >= 0 && end > start, name);

  // eslint-disable-next-line no-new-func
  return new Function(`return ${ source.slice(source.indexOf('`', start), end + 1) };`)();
}

const secret = (namespace, name, data) => ({
  metadata: { namespace, name }, data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Buffer.from(v).toString('base64')])),
});

/**
 * A PATH with a fake curl (answers GET .../me with FAKE_ME, fails as `curl -f` does without it) and a fake kubectl
 * (one Secret by name from FAKE_STORES, or every store listed B first, as a label list would sort them), each call
 * logged to FAKE_LOG. `stores` is a list of Secrets.
 */
function fakes(t, { me, stores }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p2-agent-seed-'));
  const bin = path.join(dir, 'bin');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(dir, 'stores.json'), JSON.stringify(stores));
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh
echo "curl $*" >> "$FAKE_LOG"
case "$*" in *"/me") [ -n "$FAKE_ME" ] && { printf '%s' "$FAKE_ME"; exit 0; }; exit 22 ;; esac
exit 7
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'kubectl'), `#!${ process.execPath }
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, 'kubectl ' + args.join(' ') + '\\n');
const stores = JSON.parse(fs.readFileSync(process.env.FAKE_STORES, 'utf8'));
const ns = args[args.indexOf('-n') + 1];
if (args[0] === 'get' && args[1] === 'secret') {
  const found = stores.find((s) => s.metadata.namespace === ns && s.metadata.name === args[args.indexOf('-n') + 2]);
  if (!found) { process.stderr.write('NotFound'); process.exit(1); }
  process.stdout.write(JSON.stringify(found));
} else if (args[0] === 'get' && args[1] === 'secrets') {
  process.stdout.write(JSON.stringify({ items: stores.filter((s) => s.metadata.namespace === ns) }));
} else { process.exit(1); }
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'npx'), '#!/bin/sh\necho "npx with a key of ${#FIGMA_API_KEY} characters: $*"\n', { mode: 0o755 });
  const env = {
    PATH: `${ bin }:${ process.env.PATH }`, FAKE_ME: me ? JSON.stringify(me) : '', FAKE_STORES: path.join(dir, 'stores.json'), FAKE_LOG: path.join(dir, 'log'), HOME: dir,
  };

  fs.writeFileSync(env.FAKE_LOG, '');

  return {
    dir, env, log: () => fs.readFileSync(env.FAKE_LOG, 'utf8'),
  };
}

/** Run `fn` with the fakes' environment in this process (execFileSync reads process.env). */
function within(env, fn) {
  const saved = { ...process.env };

  Object.assign(process.env, env);
  try {
    return fn();
  } finally {
    for (const key of Object.keys(env)) {
      if (saved[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[key];
      }
    }
  }
}

const TWO_STORES = [
  secret('dev-system', `dev-secrets-${ B.owner }`, { AWS_NETWORK: '{"region":"eu-west-1","vpc":"vpc-b"}', GITHUB_OAUTH_CLIENT_ID: 'b-id', GITHUB_OAUTH_CLIENT_SECRET: 'FAKE-b', FIGMA_API_KEY: 'FAKE-figma-b' }),
  secret('dev-system', `dev-secrets-${ A.owner }`, { AWS_NETWORK: '{"region":"us-west-2","vpc":"vpc-a"}', FIGMA_API_KEY: 'FAKE-figma-a-old' }),
  secret(`dev-u-${ A.id }`, 'secrets', { AWS_NETWORK: '{"region":"us-east-2","vpc":"vpc-a-moved"}', FIGMA_API_KEY: 'FAKE-figma-a-moved' }),
];

test('static: no secrets list and no .items[0] in agent-mcp.ts or the agent pod\'s seed', () => {
  const files = ['agent-mcp.ts', ...fs.readdirSync(path.join(PKG, 'seed/agent')).map((f) => `seed/agent/${ f }`)];

  for (const file of files) {
    const text = read(file);

    assert.doesNotMatch(text, /dev\.rancher\.io\/kind=secrets/, file);
    assert.doesNotMatch(text, /items\[0\]/, file);
    assert.doesNotMatch(text, /'get', 'secrets', '-n', 'dev-system'/, file);
  }
  assert.match(templateOf(read('agent-mcp.ts'), 'TOOL_MCP_WRAPPER'), /^exec node \/seed\/mcp-sync\.mjs run "\$\(basename "\$0" -mcp\.sh\)"$/m);
  assert.match(read('mcp-sync.mjs'), /const \{ personStoreValue \} = await import\('\.\/person-store\.mjs'\);/);
  // It reaches /seed as an executable; its comments do not (scripts/seed-strip.mjs).
  assert.match(read('seed.generated.ts'), /"person-store\.mjs": "#!\/usr\/bin\/env node\\n/, 'it reaches /seed');
});

test('the store GET /me names: none before the move (legacy, a stopped Finish), dev-u-<id>\'s after it', () => {
  assert.equal(personStorePlace(LEGACY_ME), null, 'R2 reads no old place');
  assert.equal(personStorePlace({ ...LEGACY_ME, legacy: undefined, moved: ['prefs'] }), null, 'adopted, store not moved yet: a Finish that stopped');
  assert.deepEqual(personStorePlace(MOVED_ME), { namespace: `dev-u-${ A.id }`, name: 'secrets' });
  assert.equal(personStorePlace(null), null, 'dev-api did not answer: nobody\'s store');
  assert.equal(personStorePlace({ owner: '', moved: [] }), null);
  assert.equal(personStorePlace({ owner: 'Bad/Name', moved: [] }), null);
  assert.equal(personStorePlace({ owner: A.owner, userId: '../x', moved: ['secrets'] }), null);
});

test('read through a fake /me and kubectl: the legacy case reads no store, the moved case dev-u-<id>\'s', (t) => {
  const legacy = fakes(t, { me: LEGACY_ME, stores: TWO_STORES });

  assert.equal(within(legacy.env, () => personStoreValue('FIGMA_API_KEY')), '', 'not A\'s old store, which holds a key');
  assert.doesNotMatch(legacy.log(), /kubectl/);
  const moved = fakes(t, { me: MOVED_ME, stores: TWO_STORES });

  assert.equal(within(moved.env, () => personStoreValue('FIGMA_API_KEY')), 'FAKE-figma-a-moved');
  assert.match(moved.log(), new RegExp(`kubectl get secret -n dev-u-${ A.id } secrets -o json`));
  const nobody = fakes(t, { me: null, stores: TWO_STORES });

  assert.deepEqual(within(nobody.env, () => personStoreData()), {}, 'no /me: no store, and kubectl is not asked');
  assert.doesNotMatch(nobody.log(), /kubectl/);
});

test('mutations: pick the store by whether /me answers, or put R1\'s old place back, and the legacy case reads one', async() => {
  const text = read('seed/agent/person-store.mjs');
  const notMoved = "  if (!Array.isArray(me?.moved) || !me.moved.includes('secrets')) {\n    return null;\n  }\n";
  const byAnswer = text.replace(notMoved, '  if (!me) {\n    return null;\n  }\n');
  const oldPlace = text.replace(notMoved, "  if (!Array.isArray(me?.moved) || !me.moved.includes('secrets')) {\n    return { namespace: 'dev-system', name: `dev-secrets-${ me?.owner }` };\n  }\n");

  for (const [mutated, want, why] of [
    [byAnswer, { namespace: `dev-u-${ A.id }`, name: 'secrets' }, 'the mutant reads the moved place before the move'],
    [oldPlace, { namespace: 'dev-system', name: `dev-secrets-${ A.owner }` }, 'the mutant reads the old store'],
  ]) {
    assert.notEqual(mutated, text);
    const mutant = await import(`data:text/javascript,${ encodeURIComponent(mutated) }`);

    assert.deepEqual(mutant.personStorePlace(LEGACY_ME), want, why);
    assert.notDeepEqual(mutant.personStorePlace(LEGACY_ME), personStorePlace(LEGACY_ME));
  }
});

test('rancher-ec2.mjs takes the AWS network from the caller\'s store, with two stores holding one', (t) => {
  const two = fakes(t, { me: MOVED_ME, stores: TWO_STORES });

  assert.deepEqual(within(two.env, () => savedAwsNetwork()), { region: 'us-east-2', vpc: 'vpc-a-moved' });
  assert.deepEqual(within(fakes(t, { me: LEGACY_ME, stores: TWO_STORES }).env, () => savedAwsNetwork()), {}, 'before the move: not A\'s old store');
  assert.deepEqual(within(fakes(t, { me: null, stores: TWO_STORES }).env, () => savedAwsNetwork()), {}, 'nobody: the environment\'s values only');

  // Mutation: restore the old read, the first store in the list that holds AWS_NETWORK, and it is B's.
  const firstHolding = () => {
    const doc = JSON.parse(spawnSync('kubectl', ['get', 'secrets', '-n', 'dev-system', '-o', 'json'], { encoding: 'utf8', env: { ...process.env, ...two.env } }).stdout);
    const holder = doc.items.find((item) => item.data?.AWS_NETWORK);

    return JSON.parse(Buffer.from(holder.data.AWS_NETWORK, 'base64').toString('utf8'));
  };

  assert.deepEqual(firstHolding(), { region: 'eu-west-1', vpc: 'vpc-b' }, 'the old rule picks B\'s');
  // parentGithub reads its OAuth app from the same store, so B's app is not offered to A's Rancher.
  const ec2 = read('seed/agent/rancher-ec2.mjs');

  assert.match(ec2, /const store = personStoreData\(\);\n\s+const id = personStoreValue\('GITHUB_OAUTH_CLIENT_ID', store\);/);
});

/** The three files /seed has that start and offer a tool, beside each other in the fakes' folder, as they are there. */
function seedMcp(dir) {
  for (const file of ['mcp-sync.mjs', 'mcp-tools.mjs', 'seed/agent/person-store.mjs']) {
    fs.copyFileSync(path.join(PKG, file), path.join(dir, path.basename(file)));
  }
}

test('the Figma wrapper starts the server with the person\'s own key, and without one says so', (t) => {
  const run = (me) => {
    const f = fakes(t, { me, stores: TWO_STORES });
    const script = path.join(f.dir, 'figma-mcp.sh');

    seedMcp(f.dir);
    fs.writeFileSync(script, templateOf(read('agent-mcp.ts'), 'TOOL_MCP_WRAPPER').replace('/seed/mcp-sync.mjs', path.join(f.dir, 'mcp-sync.mjs')));

    return spawnSync('/bin/sh', [script], { encoding: 'utf8', env: { ...f.env, HOME: f.dir }, cwd: f.dir });
  };
  const moved = run(MOVED_ME);

  assert.equal(moved.status, 0, moved.stderr);
  assert.match(moved.stdout, new RegExp(`npx with a key of ${ 'FAKE-figma-a-moved'.length } characters: -y figma-developer-mcp@`));
  for (const me of [{ ...MOVED_ME, owner: 'local---u-ccccc', userId: 'u-ccccc' }, LEGACY_ME]) {
    const none = run(me);

    assert.equal(none.status, 1, me.userId);
    assert.match(none.stderr, /No Figma key is set; add one in Workbench's Settings\./);
    assert.doesNotMatch(none.stdout, /npx/);
  }
});

test('the sync offers Figma by the person\'s own store, not by whoever has a key, to every CLI', (t) => {
  const tick = (me) => {
    const f = fakes(t, { me, stores: TWO_STORES });
    const home = path.join(f.dir, 'home');

    seedMcp(f.dir);
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, '.claude.json'), '{"mcpServers":{}}');
    const done = spawnSync(process.execPath, [path.join(f.dir, 'mcp-sync.mjs'), 'sync', home], { encoding: 'utf8', env: f.env, timeout: 10_000 });

    assert.equal(done.status, 0, done.stderr);
    assert.doesNotMatch(done.stdout + done.stderr, /FAKE-figma/, 'names only');

    // agy's is made for a server to go in, and not for none.
    return ['.claude.json', '.gemini/config/mcp_config.json'].map((file) => (fs.existsSync(path.join(home, file))
      ? Object.keys(JSON.parse(fs.readFileSync(path.join(home, file), 'utf8')).mcpServers)
      : []));
  };

  assert.deepEqual(tick(MOVED_ME), [['figma'], ['figma']]);
  assert.deepEqual(tick({ ...MOVED_ME, owner: 'local---u-ccccc', userId: 'u-ccccc' }), [[], []], 'B has a key, and C is not offered it');
  assert.deepEqual(tick(LEGACY_ME), [[], []], 'A\'s old store has a key, and it is not read before the move');
});

test('the guide writes the person\'s own layout through dev-api, and the cluster\'s only after can-i', () => {
  const guide = renderSessionTemplate(read('seed/agent/session-claude.md'), sessionTemplateValues());
  const section = guide.slice(guide.indexOf('## Changing My Work'), guide.indexOf('\n## ', guide.indexOf('## Changing My Work') + 3));

  assert.ok(section.includes('curl -s -X PUT "$API/prefs/$(curl -s $API/me/owner)/layout" --data-binary @/tmp/layout.yaml'));
  assert.ok(section.includes('curl -s -X DELETE "$API/prefs/$(curl -s $API/me/owner)/layout"'));
  // Phase 4 (P4.6): cluster default layout goes through dev-api /defaults/layout (admin or workbench-defaults-editor) rather than kubectl.
  assert.ok(section.includes('curl -s -X PUT "$API/defaults/layout" --data-binary @/tmp/layout.yaml'));
  assert.ok(section.includes('curl -s -X DELETE "$API/defaults/layout"'));
  assert.match(section.replace(/\s+/g, ' '), /On a `403` answer, write nothing else and answer only "You cannot change My Work's layout on this Rancher: it is shared, and only someone who can edit Workbench's settings can change it\."/);
  assert.doesNotMatch(section, /\| *jq\b|<owner>/, 'no jq, and no owner for the agent to work out');
});

test('agentBootVersion is unchanged: boot.sh, tmux.conf and the boot splice are as they were', () => {
  const mcp = read('agent-mcp.ts');

  assert.equal(sha(read('seed/agent/boot.sh')), '0111b73f26c4b9c0f379ff25d907ca7594803dd1eacdb4763dfd2e6618eaa111');
  assert.equal(sha(read('seed/tmux.conf')), '83dcb71db9ace93ae97854d30091623eb0c4de08c14509f7ad3013e350bc3d31');
  assert.equal(sha(mcp.slice(mcp.indexOf('export function withMcpBoot('))), '2887b877d6e952b2360112ce783ce3c5a2466923f5b657e9c64bee3f4b4fabd5');
});
