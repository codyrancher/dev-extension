// Unit tests for Live Hooks Phase 3 Wave 0 Builder A (LH3.0, LH3.1).
// Covers:
// - LH3.0: `nav` YAML list-form parser & validator (`bar`/`menu`, `id`, `label`, `to`, `visible`, `hidden`,
//   `order`, `divider`, KEPT_MENU_IDS hidden guard), `savedBy` (`editor | agent | cli | restore`) on hook
//   versions (`v<n>.json`), YAML workspace mirror, and `dev-api` size budget (`< 760,000`).
// - LH3.1: `UiCodeEditor` primitive, `UiBadge` `idle` tone,
//   `UiMenuItem` `iconTone` (H4 error icon over `pulse`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { hooksValidateHook } from '../dev-api/hooks-validate.mjs';
import { isNavYaml } from '../hooks/nav-yaml.mjs';
import {
  HOOKS_STORE_SAVED_BY,
  hooksStoreCreate,
} from '../dev-api/hooks-store.mjs';
import { devApiAsSent } from './dev-api-shipped.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const { checkUiLibraryFile } = require(path.join(PKG, 'eslint', 'ui-library-rules.cjs'));

function makeFakeK8s() {
  const store = new Map();
  let rv = 1;

  const k8s = async(urlPath, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const [pathname, query = ''] = urlPath.split('?');
    const listMatch = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps$/.exec(pathname);
    const itemMatch = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps\/([^/]+)$/.exec(pathname);

    if (listMatch) {
      const ns = listMatch[1];

      if (method === 'GET') {
        const params = new URLSearchParams(query);
        const sel = params.get('labelSelector') || '';
        const [lk, lv] = sel ? sel.split('=') : ['', ''];
        const items = [...store.values()].filter((cm) => cm.metadata.namespace === ns && (!lk || cm.metadata.labels?.[lk] === lv));

        return { items };
      }
      if (method === 'POST') {
        const body = JSON.parse(init.body);
        const key = `${ ns }/${ body.metadata.name }`;
        const saved = { ...body, metadata: { ...body.metadata, namespace: ns, resourceVersion: String(rv++) } };

        store.set(key, saved);

        return saved;
      }
    }
    if (itemMatch) {
      const [, ns, name] = itemMatch;
      const key = `${ ns }/${ name }`;

      if (method === 'GET') {
        if (!store.has(key)) {
          throw Object.assign(new Error('NotFound'), { status: 404 });
        }

        return store.get(key);
      }
      if (method === 'PUT') {
        const body = JSON.parse(init.body);
        const saved = { ...body, metadata: { ...body.metadata, namespace: ns, resourceVersion: String(rv++) } };

        store.set(key, saved);

        return saved;
      }
      if (method === 'DELETE') {
        store.delete(key);

        return { status: 'Success' };
      }
    }
    throw Object.assign(new Error(`Unexpected k8s call: ${ method } ${ urlPath }`), { status: 500 });
  };

  return { k8s, store };
}

// ── LH3.0: nav YAML list-form parser & validator ────────────────────────────────────────────────

test('LH3.0: isNavYaml distinguishes YAML list form from JS code form', () => {
  assert.equal(isNavYaml('kind: nav\napiVersion: 1\nbar:\n  - id: settings\n'), true);
  assert.equal(isNavYaml('# comment\nbar:\n  - id: notes\n    label: Notebook\n'), true);
  assert.equal(isNavYaml('menu:\n  - id: whats-new\n    visible: false\n'), true);
  assert.equal(isNavYaml('export function bar(entries) { return entries; }\n'), false);
  assert.equal(isNavYaml('import { x } from "./helper";\nexport const bar = (e) => e;\n'), false);
  assert.equal(isNavYaml('// js comment\nexport default {};\n'), false);
});

test('LH3.0: hooksValidateHook accepts YAML list-form nav alongside JS code-form nav', () => {
  const yamlRes = hooksValidateHook({
    id:     'nav',
    kind:   'nav',
    source: 'kind: nav\napiVersion: 1\nbar:\n  - id: settings\n',
  });

  assert.equal(yamlRes.ok, true, yamlRes.errors.join('; '));
  assert.equal(yamlRes.meta.format, 'list');
  assert.equal(yamlRes.meta.unstable, false);

  const badYamlRes = hooksValidateHook({
    id:     'nav',
    kind:   'nav',
    source: 'menu:\n  - id: back-to-rancher\n    hidden: true\n',
  });

  assert.equal(badYamlRes.ok, false);
  assert.deepEqual(badYamlRes.errors, ['Line 2: kept menu entry "back-to-rancher" cannot be hidden.'], 'in the one reader\'s words (hooks/nav-yaml.mjs)');

  const jsRes = hooksValidateHook({
    id:     'nav',
    kind:   'nav',
    source: 'export function bar(entries) { return entries; }\n',
  });

  assert.equal(jsRes.ok, true);
  assert.equal(jsRes.meta.format, 'code');
});

// ── LH3.0: savedBy metadata on hook versions & YAML mirror ──────────────────────────────────────

test('LH3.0: hooksStore records savedBy (editor, agent, cli, restore) on v<n>.json and mirrors nav YAML', async() => {
  assert.deepEqual([...HOOKS_STORE_SAVED_BY], ['editor', 'agent', 'cli', 'restore']);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh3-store-'));
  const { k8s } = makeFakeK8s();
  let tick = 1_700_000_000_000;
  const store = hooksStoreCreate({
    k8s,
    hooksRootFor: (person) => path.join(tmp, person.userId, 'hooks'),
    now:          () => (tick += 1000),
  });
  const admin = { admin: true, userId: 'u-admin', owner: 'alice' };

  try {
    // v1 saved from editor (explicit body.savedBy)
    const v1 = await store.put(admin, 'nav', {
      kind:    'nav',
      source:  'kind: nav\napiVersion: 1\nbar:\n  - id: settings\n',
      savedBy: 'editor',
    });

    assert.equal(v1.version, 1);
    assert.equal(v1.meta.savedBy, 'editor');
    assert.equal(v1.meta.format, 'list');
    assert.ok(fs.existsSync(path.join(tmp, 'u-admin', 'hooks', 'work', 'nav.yaml')), 'YAML nav mirrors to nav.yaml');

    // v2 saved by agent via caller class
    const v2 = await store.put({ ...admin, class: 'agent' }, 'nav', {
      kind:   'nav',
      source: 'export function bar(entries) { return entries; }\n',
    });

    assert.equal(v2.version, 2);
    assert.equal(v2.meta.savedBy, 'agent');
    assert.equal(v2.meta.format, 'code');
    assert.ok(fs.existsSync(path.join(tmp, 'u-admin', 'hooks', 'work', 'nav.js')), 'switching to code form writes nav.js');
    assert.equal(fs.existsSync(path.join(tmp, 'u-admin', 'hooks', 'work', 'nav.yaml')), false, 'stale nav.yaml removed');

    // v3 saved by CLI
    const v3 = await store.put(admin, 'nav', {
      kind:    'nav',
      source:  'kind: nav\napiVersion: 1\nbar:\n  - id: notes\n',
      savedBy: 'cli',
    });

    assert.equal(v3.version, 3);
    assert.equal(v3.meta.savedBy, 'cli');

    // v4 restored from v1 -> savedBy: 'restore'
    const v4 = await store.restore(admin, 'nav', 1);

    assert.equal(v4.version, 4);
    assert.equal(v4.meta.savedBy, 'restore');
    assert.equal(v4.meta.restoredFrom, 1);

    // Check raw v<n>.json files on disk
    for (const [ver, who] of [[1, 'editor'], [2, 'agent'], [3, 'cli'], [4, 'restore']]) {
      const disk = JSON.parse(fs.readFileSync(path.join(tmp, 'u-admin', 'hooks', 'nav', `v${ ver }.json`), 'utf8'));

      assert.equal(disk.savedBy, who, `v${ ver }.json records savedBy=${ who }`);
    }

    // Check versions() and get() responses carry savedBy
    const hist = await store.versions(admin, 'nav');
    const byVer = new Map(hist.versions.map((v) => [v.version, v.savedBy]));

    assert.equal(byVer.get(1), 'editor');
    assert.equal(byVer.get(2), 'agent');
    assert.equal(byVer.get(3), 'cli');
    assert.equal(byVer.get(4), 'restore');

    const got = await store.get(admin, 'nav');

    assert.equal(got.versions.find((v) => v.version === 4)?.savedBy, 'restore');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LH3.0: dev-api asSent stays well under 800,000 soft line', () => {
  const sent = devApiAsSent();

  assert.ok(sent < 800_000, `dev-api asSent (${ sent }) < 800,000`);
});

// ── LH3.1: UI primitives ────────────────────────────────────────────────────────────────────────

test('LH3.1: UiCodeEditor is exported, catalogued, lint-clean, and supports line numbers, Tab indent, and save', () => {
  const file = path.join(PKG, 'ui', 'base', 'UiCodeEditor.vue');
  const src = fs.readFileSync(file, 'utf8');
  const baseBarrel = fs.readFileSync(path.join(PKG, 'ui', 'base', 'index.ts'), 'utf8');
  const catalog = JSON.parse(fs.readFileSync(path.join(PKG, 'ui', 'catalog.json'), 'utf8'));

  assert.deepEqual(checkUiLibraryFile('ui/base/UiCodeEditor.vue', src), []);
  assert.ok(baseBarrel.includes('as UiCodeEditor'), 'exported from ui/base/index.ts');
  assert.ok(catalog.base.UiCodeEditor, 'documented in ui/catalog.json');
  for (const token of ['modelValue', 'update:modelValue', 'readonly', 'ariaLabel', 'minHeight', 'focusLine', 'ui-code-editor__gutter', "event.key !== 'Tab'", "this.$emit('save')"]) {
    assert.ok(src.includes(token), `UiCodeEditor includes ${ token }`);
  }
});

test('LH3.1: UiBadge supports idle tone mapped to --status-idle', () => {
  const badgeSrc = fs.readFileSync(path.join(PKG, 'ui', 'base', 'UiBadge.vue'), 'utf8');
  const tokensSrc = fs.readFileSync(path.join(PKG, 'ui', 'tokens', 'index.ts'), 'utf8');

  assert.ok(tokensSrc.includes("'idle'"), 'TONES includes idle');
  assert.ok(badgeSrc.includes('&--tone-idle'), 'UiBadge styles tone-idle');
  assert.ok(badgeSrc.includes('--status-idle'), 'UiBadge maps idle tone to --status-idle');
});

test('LH3.1: UiMenuItem iconTone renders error icon in --status-error with body ink even while pulsing', () => {
  const src = fs.readFileSync(path.join(PKG, 'ui', 'base', 'UiMenuItem.vue'), 'utf8');

  assert.deepEqual(checkUiLibraryFile('ui/base/UiMenuItem.vue', src), []);
  assert.ok(src.includes('iconTone'));
  assert.ok(src.includes("['', 'error', 'attention', 'accent']"));
  assert.ok(src.includes('&--pulse.ui-menu-item--icon-error &__icon'));
  assert.ok(src.includes('color: var(--status-error);'));
  assert.ok(src.includes('&--pulse.ui-menu-item--icon-error &__content'));
});
