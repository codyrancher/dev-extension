// Multi-user P1.9a's relink (S7), as the migration runner runs it, on a real directory in the temp dir with real cp
// and mv. The site is the one D measured: the old standing template, A's tree linked from it, the administrator's
// template made by linking a tree that still held its files, the administrator's two trees deduped against each other,
// and a copy an earlier relink kept. The relink plans by whose each node_modules is, never by who the standing person
// is; counts only inodes another person's node_modules holds; covers the per-owner templates; applies what it planned
// even when an earlier item leaves a template the only one on the standing template; and never takes a kept copy's name
// twice. Each of those, restore reading where apply kept the copy, and template()'s copy of a tree linked from
// outside, has a mutation of tree-links.mjs (or migrate-p1.mjs) the tests catch.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { TREE_LINKS_RELINK } from '../dev-api/tree-links.mjs';
import { MIGRATE_P1_REGISTRY } from '../dev-api/migrate-p1.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODULE = path.join(here, '..', 'dev-api', 'tree-links.mjs');
const RUNNER = path.join(here, '..', 'dev-api', 'migrate-p1.mjs');
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const ADMIN = 'local---u-admin';
const A = 'local---u-a';
const HASH12 = 'abcdef012345';
const FILES = ['react/index.js', 'react/package.json', 'vue/dist/vue.js', '.bin/marker'];
const STANDING_TEMPLATE = ['.shared', 'template', HASH12, 'node_modules'];
const ADMIN_TEMPLATE = ['.shared', 'people', ADMIN, 'template', HASH12, 'node_modules'];
const OLD_KEPT = ['.shared', 'relink', 'lte-old', '0123456789abcdef'];
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');
const modules = (ws) => [ws, 'dashboard', 'node_modules'];
const TEMPLATE_ID = `.template-${ hash(ADMIN).slice(0, 16) }-${ HASH12 }`;

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function link(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.linkSync(from, to);
}

/** Links every file of the old standing template into `parts`, as a tree linked from it before P1.9a was. */
function linkFromStanding(root, parts) {
  for (const f of FILES) {
    link(path.join(root, ...STANDING_TEMPLATE, f), path.join(root, ...parts, f));
  }
}

function site() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-relink-'));

  for (const f of FILES) {
    put(path.join(root, ...STANDING_TEMPLATE, f), `content of ${ f }\n`);
  }
  // The administrator's template, made by linking one of their trees while it still held the standing template's files.
  linkFromStanding(root, ADMIN_TEMPLATE);
  // A's tree, linked from the standing template, with a file of its own linked twice inside it.
  linkFromStanding(root, modules('lte-a'));
  put(path.join(root, ...modules('lte-a'), 'own.js'), 'mine\n');
  link(path.join(root, ...modules('lte-a'), 'own.js'), path.join(root, ...modules('lte-a'), 'own-again.js'));
  // The administrator's two trees, relinked already and deduped against each other: one person's own links.
  for (const f of FILES) {
    put(path.join(root, ...modules('lte-admin-1'), f), `the administrator's ${ f }\n`);
    link(path.join(root, ...modules('lte-admin-1'), f), path.join(root, ...modules('lte-admin-2'), f));
  }
  // A copy an earlier relink kept, still on the standing template's inodes: no pod mounts it.
  linkFromStanding(root, OLD_KEPT);
  // A tree with no node_modules, and a directory that is no workspace's.
  fs.mkdirSync(path.join(root, 'lte-empty', 'dashboard'), { recursive: true });
  fs.mkdirSync(path.join(root, '.artifacts'), { recursive: true });

  return root;
}

/** The inodes of every regular file under a directory: the S7 check, done independently of the module. */
function inodes(root, parts) {
  const found = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);

      if (e.isDirectory()) {
        walk(full);
      } else if (e.isFile()) {
        found.add(fs.lstatSync(full).ino);
      }
    }
  };

  walk(path.join(root, ...parts));

  return found;
}

/** How many inodes two directories share. */
function common(root, a, b) {
  const theirs = inodes(root, b);

  return [...inodes(root, a)].filter((ino) => theirs.has(ino)).length;
}

const OWNERS = {
  'lte-admin-1': ADMIN, 'lte-admin-2': ADMIN, 'lte-admin-3': ADMIN, 'lte-a': A, 'lte-a-2': A, 'lte-empty': A,
};

function deps(root, extra = {}) {
  const ran = [];
  const idled = [];
  let clock = Date.parse('2026-12-09T12:00:00.000Z');

  return {
    ran,
    idled,
    fs,
    path,
    root,
    hash,
    owner: async(ws) => OWNERS[ws] || '',
    idle:  async(ws) => {
      idled.push(ws);

      return { idle: true };
    },
    now: () => {
      clock += 1000;

      return clock;
    },
    run: async(argv, opts) => {
      ran.push([argv[0], argv[1], opts?.uid]);
      const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8' });

      return { code: r.status, stderr: r.stderr };
    },
    ...extra,
  };
}

/** Plan, then apply each item, with the migration `m`, and what S7 finds after. */
async function relinked(m, root = site(), extra = {}) {
  const d = deps(root, extra);
  const plan = await m.plan(d);
  const results = [];

  for (const item of plan.items) {
    results.push(await m.apply(item, d));
  }

  return {
    root,
    d,
    plan,
    results,
    // A's tree against everybody else's, and the administrator's template against the standing one.
    shared: common(root, modules('lte-a'), STANDING_TEMPLATE) + common(root, modules('lte-a'), ADMIN_TEMPLATE) + common(root, ADMIN_TEMPLATE, STANDING_TEMPLATE),
  };
}

/** tree-links.mjs (or another module) with changes, each `[from, to]` found once, imported from the temp dir. */
async function mutated(pairs, file = MODULE) {
  let source = fs.readFileSync(file, 'utf8');

  for (const [from, to] of pairs) {
    assert.equal(source.split(from).length, 2, `the mutation's target is in ${ path.basename(file) } once: ${ from }`);
    source = source.replace(from, () => to);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-relink-mutant-'));

  // Neither module imports anything, so a copy anywhere runs as it is.
  fs.writeFileSync(path.join(dir, path.basename(file)), source);

  return import(pathToFileURL(path.join(dir, path.basename(file))).href);
}

test('the plan lists A\'s tree and the administrator\'s template, by counts and hashes, whoever the standing person is', async() => {
  const root = site();
  const plan = await TREE_LINKS_RELINK.plan(deps(root));

  assert.equal(common(root, modules('lte-a'), ADMIN_TEMPLATE), 4, 'the site: A\'s tree shares four files with the administrator\'s template');
  assert.deepEqual(plan.items.map((i) => i.id), ['lte-a', TEMPLATE_ID]);
  const [tree, template] = plan.items;

  assert.deepEqual({ ...tree, fingerprint: '', what: '' }, {
    id: 'lte-a', kind: 'tree', workspace: 'lte-a', owner: hash(A).slice(0, 16), entries: 10, shared: 4, fingerprint: '', what: '',
  });
  assert.deepEqual({ ...template, fingerprint: '', what: '' }, {
    id: TEMPLATE_ID, kind: 'template', template: HASH12, owner: hash(ADMIN).slice(0, 16), entries: 8, shared: 4, fingerprint: '', what: '',
  });
  assert.match(tree.fingerprint, /^[0-9a-f]{16}$/);
  assert.equal(tree.fingerprint, template.fingerprint, 'the same four inodes');
  assert.ok(!('kept' in tree), 'where the old directory is kept is the apply\'s to choose');
  assert.ok(!JSON.stringify(plan).includes(A) && !JSON.stringify(plan).includes(ADMIN), 'no owner by name');
  assert.deepEqual(plan.counts, { trees: 1, templates: 1, shared: 8 });
  assert.deepEqual(await TREE_LINKS_RELINK.plan(deps(root)), plan, 'planning again is the same report');
  // The standing person is not asked: A is that person on a cluster where A's store came first, and A's tree is still
  // listed; naming anybody else, or nobody, changes nothing.
  for (const standing of [A, ADMIN, '']) {
    assert.deepEqual(await TREE_LINKS_RELINK.plan(deps(root, { standing: async() => standing })), plan, `standing ${ standing || 'unknown' }`);
  }
});

test('links among one person\'s own node_modules are not counted', async() => {
  const root = site();

  assert.equal(common(root, modules('lte-admin-1'), modules('lte-admin-2')), 4, 'the site: the administrator\'s trees share four files');
  const plan = await TREE_LINKS_RELINK.plan(deps(root));

  assert.ok(!plan.items.some((i) => i.id.startsWith('lte-admin')), 'one person\'s deduped trees are not listed');
  // Nor is A's own file linked twice, nor a link into the copy an earlier relink kept.
  assert.equal(plan.items[0].shared, 4);
});

test('apply gives A\'s tree and the administrator\'s template their own files, keeps the old ones apart, and leaves the rest', async() => {
  const {
    root, plan, results, shared, d,
  } = await relinked(TREE_LINKS_RELINK);
  const mine = path.join(root, ...modules('lte-a'));

  assert.deepEqual(results.map((r) => [r.id, r.state]), [['lte-a', 'applied'], [TEMPLATE_ID, 'applied']]);
  assert.equal(shared, 0, 'S7: A\'s tree shares nothing with either template, nor the administrator\'s template with the standing one');
  assert.equal(common(root, modules('lte-a'), modules('lte-admin-1')), 0);
  assert.equal(fs.readFileSync(path.join(mine, 'vue/dist/vue.js'), 'utf8'), 'content of vue/dist/vue.js\n');
  assert.equal(fs.lstatSync(path.join(mine, 'own.js')).ino, fs.lstatSync(path.join(mine, 'own-again.js')).ino, 'a link inside the tree stays one');
  assert.equal(common(root, modules('lte-admin-1'), modules('lte-admin-2')), 4, 'the administrator\'s own links are left');
  for (const [r, item] of results.map((r, i) => [r, plan.items[i]])) {
    assert.match(r.kept, new RegExp(`^\\.shared/relink/${ item.id.replace(/\./g, '\\.') }/${ item.fingerprint }-\\d{17}$`), 'the result says where the old directory is');
    assert.ok(fs.existsSync(path.join(root, r.kept, 'react/index.js')));
  }
  assert.ok(!fs.existsSync(path.join(root, 'lte-a', 'dashboard', '.node_modules.relink')));
  assert.ok(d.ran.every(([, , uid]) => uid === 1000), 'every command as the trees\' user');
  assert.deepEqual(d.idled, ['lte-a'], 'a tree waits until nothing works in it; a template has nobody working in it');

  // A second apply finds each done; a later plan lists nothing.
  for (const item of plan.items) {
    assert.deepEqual(await TREE_LINKS_RELINK.apply(item, deps(root)), { id: item.id, state: 'already' });
  }
  assert.deepEqual((await TREE_LINKS_RELINK.plan(d)).items, []);
});

test('the standing template is whose links it: alone A\'s, then nobody\'s when somebody else\'s tree links it too', async() => {
  const { root } = await relinked(TREE_LINKS_RELINK);

  // A's next tree and an unowned one linked from it, as install links the standing person's and nobody's.
  linkFromStanding(root, modules('lte-a-2'));
  linkFromStanding(root, modules('lte-unowned'));
  assert.deepEqual((await TREE_LINKS_RELINK.plan(deps(root))).items, [], 'only A links it, so it is A\'s');
  // The administrator's tree linked from it as well: both people's trees are listed, the unowned one is nobody's.
  linkFromStanding(root, modules('lte-admin-3'));
  assert.deepEqual((await TREE_LINKS_RELINK.plan(deps(root))).items.map((i) => i.id), ['lte-a-2', 'lte-admin-3']);
});

test('restore swaps the kept directory back from the result apply kept, and reads an older report\'s item', async() => {
  const {
    root, plan, results, d,
  } = await relinked(TREE_LINKS_RELINK);
  const [tree, template] = plan.items;

  assert.deepEqual(await TREE_LINKS_RELINK.restore(tree, d, results[0]), { id: 'lte-a', state: 'restored' });
  assert.deepEqual(await TREE_LINKS_RELINK.restore(template, d, results[1]), { id: TEMPLATE_ID, state: 'restored' });
  assert.equal(common(root, modules('lte-a'), ADMIN_TEMPLATE), 4, 'linked as it was');
  assert.ok(!fs.existsSync(path.join(root, results[0].kept)));
  assert.ok(!fs.existsSync(path.join(root, 'lte-a', 'dashboard', '.node_modules.restored')));
  assert.deepEqual(await TREE_LINKS_RELINK.restore(tree, d, results[0]), { id: 'lte-a', state: 'nothing', why: 'its old node_modules was not kept' });
  // A kept copy anywhere but under .shared/relink is never moved.
  assert.equal((await TREE_LINKS_RELINK.restore(tree, d, { kept: '.shared/relink/../../lte-admin-1/dashboard/node_modules' })).state, 'nothing');
  assert.equal(common(root, modules('lte-admin-1'), modules('lte-admin-2')), 4);
  // An item of a report from before the apply chose the name: its own `kept`.
  const old = { id: 'lte-old', workspace: 'lte-old', kept: OLD_KEPT.join('/') };

  fs.mkdirSync(path.join(root, 'lte-old', 'dashboard'), { recursive: true });
  assert.deepEqual(await TREE_LINKS_RELINK.restore(old, d), { id: 'lte-old', state: 'restored' });
  assert.equal(common(root, modules('lte-old'), STANDING_TEMPLATE), 4);
  // A link in place of node_modules is never moved onto.
  const again = await relinked(TREE_LINKS_RELINK, site());

  fs.rmSync(path.join(again.root, ...modules('lte-a')), { recursive: true });
  fs.symlinkSync(path.join(again.root, '.artifacts'), path.join(again.root, ...modules('lte-a')));
  assert.deepEqual(await TREE_LINKS_RELINK.restore(again.plan.items[0], again.d, again.results[0]), { id: 'lte-a', state: 'failed', why: 'its node_modules is not its own directory' });
  assert.deepEqual(fs.readdirSync(path.join(again.root, '.artifacts')), []);
});

test('no apply takes a kept copy\'s name: not after a restore emptied it, not when a later plan has the same fingerprint', async() => {
  const root = site();
  const d = deps(root);
  const first = (await TREE_LINKS_RELINK.plan(d)).items[0];
  const applied = await TREE_LINKS_RELINK.apply(first, d);

  // Restored, so the name is free again, and planned again: the same inodes, so the same fingerprint.
  assert.equal((await TREE_LINKS_RELINK.restore(first, d, applied)).state, 'restored');
  const second = (await TREE_LINKS_RELINK.plan(deps(root))).items[0];

  assert.equal(second.fingerprint, first.fingerprint);
  const again = await TREE_LINKS_RELINK.apply(second, deps(root, { now: d.now }));

  assert.equal(again.state, 'applied');
  assert.notEqual(again.kept, applied.kept, 'a name an applied result recorded is not taken again');
  // Linked back onto the old inodes by hand (as the dedupe did on the test Rancher) and planned again: applied, the first
  // kept copy left as it is.
  fs.rmSync(path.join(root, ...modules('lte-a')), { recursive: true });
  linkFromStanding(root, modules('lte-a'));
  const third = (await TREE_LINKS_RELINK.plan(deps(root))).items[0];
  const last = await TREE_LINKS_RELINK.apply(third, deps(root, { now: d.now }));

  assert.equal(last.state, 'applied');
  assert.equal(new Set([applied.kept, again.kept, last.kept]).size, 3);
  assert.ok(fs.existsSync(path.join(root, again.kept, 'react/index.js')));
  // And a directory already at the name it would choose is left alone: the next name is taken.
  fs.rmSync(path.join(root, ...modules('lte-a')), { recursive: true });
  linkFromStanding(root, modules('lte-a'));
  const fourth = (await TREE_LINKS_RELINK.plan(deps(root))).items[0];
  const at = `${ fourth.fingerprint }-20261209120001000`;

  put(path.join(root, '.shared', 'relink', 'lte-a', at, 'somebody-else'), 'x');
  const fixed = deps(root, { now: () => Date.parse('2026-12-09T12:00:01.000Z') });
  const taken = await TREE_LINKS_RELINK.apply(fourth, fixed);

  assert.equal(taken.kept, `.shared/relink/lte-a/${ at }-2`);
  assert.deepEqual(fs.readdirSync(path.join(root, '.shared', 'relink', 'lte-a', at)), ['somebody-else']);
});

test('apply refuses what changed since the plan, and a tree something is working in', async() => {
  const root = site();
  const d = deps(root);
  const [item] = (await TREE_LINKS_RELINK.plan(d)).items;

  assert.deepEqual(await TREE_LINKS_RELINK.apply(item, { ...deps(root), owner: async() => 'local---u-b' }), { id: 'lte-a', state: 'skipped', why: 'its owner changed since the plan' });
  assert.deepEqual(await TREE_LINKS_RELINK.apply(item, deps(root, { idle: async() => ({ idle: false, why: '1 conversation open on it' }) })), { id: 'lte-a', state: 'skipped', why: 'it is not idle: 1 conversation open on it' });
  // node_modules made a link to somewhere else: not followed.
  const mine = path.join(root, ...modules('lte-a'));

  fs.renameSync(mine, `${ mine }.real`);
  fs.symlinkSync(`${ mine }.real`, mine);
  assert.deepEqual(await TREE_LINKS_RELINK.apply(item, deps(root)), { id: 'lte-a', state: 'skipped', why: 'its node_modules is not there as its own directory' });
  assert.equal(common(root, `${ modules('lte-a').join('/') }.real`.split('/'), STANDING_TEMPLATE), 4);
});

test('the relink is registered with the runner, after the grants, with no standing person, and restore is handed apply\'s result', async() => {
  assert.deepEqual(MIGRATE_P1_REGISTRY.at(-1), { name: 'tree-relink', step: 'P1.9a' });
  assert.match(server, /\.\.\.TREE_LINKS_RELINK,\n\s+deps: \(\) => \(\{\n\s+fs, path, root: WORKSPACES_ROOT, run: treeLinksRun, owner: treeLinksOwner, idle: treeLinksIdle, hash: \(text\) => crypto\.createHash\('sha256'\)\.update\(text\)\.digest\('hex'\),\n\s+\}\),/);
  assert.match(server, /const treeLinksGate = treeLinksGateFor\(\{\n\s+idle: +treeLinksIdle,/);

  // Through the runner: plan, apply by the plan's hash, restore by id.
  const runner = async(migrateP1For) => {
    const root = site();
    const kept = {};
    const m = migrateP1For({
      migrations: [{ ...TREE_LINKS_RELINK, deps: () => deps(root) }],
      read:       async() => ({ ...kept }),
      write:      async(name, value) => {
        kept[name] = JSON.stringify(value);
      },
      hash,
    });
    const planned = await m.plan('tree-relink');

    await m.apply('tree-relink', { hash: planned.body.hash });
    await m.idle();
    await m.restore('tree-relink', { ids: ['lte-a'] });
    await m.idle();

    return { root, results: (await m.get('tree-relink')).body.report.results };
  };
  const { migrateP1For } = await import('../dev-api/migrate-p1.mjs');
  const real = await runner(migrateP1For);

  assert.equal(real.results['lte-a'].state, 'restored');
  assert.equal(real.results[TEMPLATE_ID].state, 'applied');
  assert.equal(common(real.root, modules('lte-a'), STANDING_TEMPLATE), 4, 'put back from where apply kept it');

  // Mutation: a runner that hands restore only the item finds nothing to put back.
  const blind = await runner((await mutated([['(item, { applied }) => m.restore(item, deps, applied)', '(item) => m.restore(item, deps)']], RUNNER)).migrateP1For);

  assert.equal(blind.results['lte-a'].state, 'nothing');
});

test('mutations: planning by the standing person, counting one person\'s own links, skipping templates and judging whose again mid-run are caught', async() => {
  // Leaving out the standing person's trees, with A standing: A's tree is not copied and S7 stays unmet.
  const standing = await relinked((await mutated([
    ['  const survey = await treeLinksSurvey(deps);\n  const items = [];', '  const survey = await treeLinksSurvey(deps);\n  const items = [];\n  const standing = await deps.standing();'],
    ['survey.places.filter((p) => p.owner)', 'survey.places.filter((p) => p.owner && p.owner !== standing)'],
  ])).TREE_LINKS_RELINK, site(), { standing: async() => A });

  assert.deepEqual(standing.plan.items.map((i) => i.id), [TEMPLATE_ID]);
  assert.notEqual(standing.shared, 0);

  // Any other holder counted: the administrator's deduped trees are listed, which the plan test refuses.
  const anyone = await mutated([['survey.holders.get(key).some((other) => other.whose !== place.whose)', 'survey.holders.get(key).some((other) => other !== place)']]);

  assert.deepEqual((await anyone.TREE_LINKS_RELINK.plan(deps(site()))).items.map((i) => i.id), ['lte-a', 'lte-admin-1', 'lte-admin-2', TEMPLATE_ID]);

  // Templates left out: the administrator's template keeps the standing template's inodes, and with it not seen the
  // standing template looks A's alone, so nothing is planned at all.
  const trees = await relinked((await mutated([['for (const owner of await treeLinksNames(fs, people, TREE_LINKS_OWNER)) {', 'for (const owner of []) {']])).TREE_LINKS_RELINK);

  assert.deepEqual(trees.plan.items, []);
  assert.equal(common(trees.root, ADMIN_TEMPLATE, modules('lte-a')), 4);

  // Whose judged again after each copy: once A's tree is copied the administrator's template is the only one on the
  // standing template, so it is called done and stays linked for A's next tree to share.
  const again = await relinked((await mutated([
    ['if (!place.owner && place.whose === undefined) {', 'if (!place.owner) {'],
    ['place.whose = place.owner || (place.whose ?? (people.size === 1 ? [...people][0] : \'\'));', 'place.whose = place.owner || (people.size === 1 ? [...people][0] : \'\');'],
  ])).TREE_LINKS_RELINK);

  assert.deepEqual(again.results.map((r) => r.state), ['applied', 'already']);
  assert.equal(common(again.root, ADMIN_TEMPLATE, STANDING_TEMPLATE), 4);
});

test('mutations: a reused name, a name taken over and a linked copy are caught', async() => {
  // The name by fingerprint alone: after a restore the second apply takes the first one's name.
  const bare = (await mutated([[
    '`${ item.fingerprint }-${ new Date(deps.now?.() ?? Date.now()).toISOString().replace(/[^0-9]/g, \'\') }`',
    '`${ item.fingerprint }`',
  ]])).TREE_LINKS_RELINK;
  const root = site();
  const d = deps(root);
  const [item] = (await bare.plan(d)).items;
  const first = await bare.apply(item, d);

  await bare.restore(item, d, first);
  assert.equal((await bare.apply((await bare.plan(deps(root))).items[0], deps(root))).kept, first.kept, 'the name reused: what the test above refuses');

  // No look for what is at the name: the old node_modules is moved into somebody else's directory.
  const over = (await mutated([['treeLinksThere(fs, path.join(top, kept))', 'false']])).TREE_LINKS_RELINK;
  const site2 = site();
  const [lte] = (await over.plan(deps(site2))).items;

  put(path.join(site2, '.shared', 'relink', 'lte-a', `${ lte.fingerprint }-20261209120001000`, 'somebody-else'), 'x');
  await over.apply(lte, deps(site2, { now: () => Date.parse('2026-12-09T12:00:01.000Z') }));
  assert.deepEqual(fs.readdirSync(path.join(site2, '.shared', 'relink', 'lte-a', `${ lte.fingerprint }-20261209120001000`)).sort(), ['node_modules', 'somebody-else']);

  // A copy made by linking is refused by the copy check, and nothing is swapped.
  const linking = await relinked((await mutated([["run(['cp', '-a', modules, copy]", "run(['cp', '-al', modules, copy]"]])).TREE_LINKS_RELINK);

  assert.deepEqual(linking.results.map((r) => r.state), ['failed', 'failed']);
  assert.equal(common(linking.root, modules('lte-a'), STANDING_TEMPLATE), 4);
});

test('template() copies a tree holding files linked from outside it, so a template never hands them on', async() => {
  const make = async(mod) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-relink-template-'));
    const links = mod.treeLinksFor({
      fs,
      path,
      root,
      uid:      process.getuid(),
      run:      async(argv) => ({ code: spawnSync(argv[0], argv.slice(1)).status ?? 1, stderr: '' }),
      owner:    async() => ADMIN,
      standing: async() => A,
    });

    // The administrator's tree, one file its own and the rest still the standing template's.
    for (const f of FILES) {
      put(path.join(root, ...STANDING_TEMPLATE, f), `content of ${ f }\n`);
    }
    put(path.join(root, ...modules('lte-admin-1'), 'own.js'), 'own\n');
    linkFromStanding(root, modules('lte-admin-1'));
    assert.deepEqual(await links.template('lte-admin-1', '0123456789ab'), { state: 'made' });

    return common(root, ['.shared', 'people', ADMIN, 'template', '0123456789ab', 'node_modules'], STANDING_TEMPLATE);
  };

  assert.equal(await make(await import('../dev-api/tree-links.mjs')), 0, 'copied: the template shares nothing with the standing one');
  // Mutations: always linking, or a scan blind to outside links, makes the template the standing one's again.
  assert.equal(await make(await mutated([['!treeLinksOutside(await treeLinksScan(fs, path, tree.at)).length', 'true']])), 4);
  assert.equal(await make(await mutated([['.filter(([, [nlink, seen]]) => seen < nlink)', '.filter(([, [nlink, seen]]) => seen < 0)']])), 4);
});
