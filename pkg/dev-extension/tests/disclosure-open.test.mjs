// UiDisclosure is controlled (ui/base/UiDisclosure.vue): its body is drawn only while `open` says so, and its head
// only asks for it to change (`update:open`). A use that binds no `open` can never open (verifier's sweep,
// 2026-12-20): My Work's "Follow an issue" never opened, on main too. The widget now keeps its own state, and every
// use in the tree is held to binding one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  PKG, Vue, compile, stub, mount, flush, click,
} from './sfc-mount-rig.mjs';

const UiDisclosure = compile('ui/base/UiDisclosure.vue', {});
const ui = (names) => Object.fromEntries(names.map((name) => [name, stub(name)]));

/** IssueListWidget with its imports stubbed, its list empty, and the real UiDisclosure. */
function widget(source = 'followed') {
  const Widget = compile('components/home/widgets/IssueListWidget.vue', {
    ...ui(['Stack', 'Row', 'Box', 'UiBadge', 'UiText', 'UiLink', 'UiEmptyState', 'UiButton', 'UiNoticeRow', 'UiInput', 'UiModal', 'WorkRow', 'ConnectGithub']),
    // The list itself is not what is tested: its slots take each row, and there are none.
    WorkList: { name: 'WorkList', render: () => Vue.h('div', { 'data-stub': 'WorkList' }) },
    UiDisclosure,
    emptySentence:             () => '',
    followedUnreadableLine:    () => '',
    followedUnreadablePreview: () => null,
    issueRows:                 () => [],
    rowActions:                () => [],
    parseIssueKey:             () => null,
    home:                      Vue.reactive({ queue: { work: null }, followed: [] }),
    homeRepo:                  () => 'example/repo',
    workspaceOf:               () => null,
    serviceState:              () => 'ok',
    readFollowed:              async() => {},
    queueLoading:              () => false,
    workspaceRoute:            () => ({}),
    issuesByNumber:            async() => ({}),
    patchPrefs:                async() => {},
    issueStage:                () => null,
    stepsFor:                  () => [],
    knownStatus:               () => null,
    storedStages:              async() => ({}),
    statusHue:                 () => 'muted',
    ago:                       () => '1m',
  });

  return mount(() => Vue.h(Widget, { widget: { id: 'issues', type: 'issue-list', config: { source, showStages: false, rows: 5, columns: [] } } }));
}

test('My Work\'s "Follow an issue" starts shut, opens on its head, and shuts again', async(t) => {
  const shown = widget();

  t.after(() => shown.unmount());
  await flush();
  const head = shown.host.querySelector('.ui-disclosure__head');
  const field = () => shown.host.querySelector('[aria-label="Follow an issue by number or link"]');

  assert.ok(head, 'the disclosure is there');
  assert.match(head.textContent, /Follow an issue/);
  assert.equal(head.getAttribute('aria-expanded'), 'false');
  assert.equal(field(), null, 'shut at first');
  click(head);
  await flush();
  assert.equal(head.getAttribute('aria-expanded'), 'true');
  assert.ok(field(), 'its field, once its head is pressed');
  click(head);
  await flush();
  assert.equal(field(), null, 'and pressed again, shut');
});

/** Every `.vue` file under `dir`. */
function vueFiles(dir) {
  return fs.readdirSync(path.join(PKG, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(dir, entry.name);

    return entry.isDirectory() ? vueFiles(rel) : (entry.name.endsWith('.vue') ? [rel] : []);
  });
}

/** Each `<UiDisclosure …>` opening tag in a file's text, comments left out, as `{ line, tag }`. */
function tagsIn(source) {
  const text = source.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' '));
  const out = [];

  for (const found of text.matchAll(/<UiDisclosure\b/g)) {
    let quote = '';
    let at = found.index + found[0].length;

    // To the `>` that ends the tag: one inside an attribute's quotes (`:x="a > b"`) does not.
    for (; at < text.length; at++) {
      const ch = text[at];

      if (quote) {
        quote = ch === quote ? '' : quote;
      } else if (ch === '"' || ch === '\'') {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
    }
    out.push({ line: text.slice(0, found.index).split('\n').length, tag: text.slice(found.index, at + 1) });
  }

  return out;
}

const disclosures = (file) => tagsIn(fs.readFileSync(path.join(PKG, file), 'utf8')).map((d) => ({ file, ...d }));

const BINDS_OPEN = /\s(?::open|v-bind:open|v-model:open|v-model)(?=[\s=/>])/;

test('every UiDisclosure in the tree binds its open state, since nothing else can open it', () => {
  const all = ['components', 'pages', 'ui'].flatMap(vueFiles).flatMap(disclosures);

  assert.ok(all.length >= 20, `the sweep finds the tree's disclosures (${ all.length })`);
  assert.ok(all.some((d) => d.file.endsWith('IssueListWidget.vue')), 'IssueListWidget\'s among them');
  assert.deepEqual(all.filter((d) => !BINDS_OPEN.test(d.tag)).map((d) => `${ d.file }:${ d.line }`), []);
});

test('the sweep tells a bound disclosure from one that is not', () => {
  assert.deepEqual(tagsIn('<div>\n  <!-- <UiDisclosure> in a comment -->\n  <UiDisclosure\n    :hint="a > b"\n    :open="shown"\n  >\n</div>'), [
    { line: 3, tag: '<UiDisclosure\n    :hint="a > b"\n    :open="shown"\n  >' },
  ], 'a tag to its own end, past a `>` in quotes, and none in a comment');

  for (const tag of ['<UiDisclosure :open="a">', '<UiDisclosure v-model:open="a">', '<UiDisclosure v-model="a">', '<UiDisclosure\n  bordered\n  :open="x > 1"\n>']) {
    assert.ok(BINDS_OPEN.test(tag), tag);
  }
  for (const tag of ['<UiDisclosure bordered>', '<UiDisclosure :opened="a">', '<UiDisclosure @update:open="a">', '<UiDisclosure data-open="a">']) {
    assert.equal(BINDS_OPEN.test(tag), false, tag);
  }
});

test('on a phone the head\'s words stand in the middle of its 44px, and the chevron stays on the first line of them', () => {
  const styles = fs.readFileSync(path.join(PKG, 'ui/base/UiDisclosure.vue'), 'utf8').split('<style')[1];
  const phone = styles.lastIndexOf('@media (max-width: 760px)');

  assert.match(styles.slice(phone), /^@media \(max-width: 760px\) \{\n\s+&__head\s+\{ flex-wrap: wrap; align-content: center; \}\n\s+&__summary \{ flex-basis: 0; \}/);
  // The words' own `flex` comes first, or it would take the 0 back and the words would go under the chevron.
  assert.ok(styles.indexOf('flex:        1 1 auto') < phone);
});
