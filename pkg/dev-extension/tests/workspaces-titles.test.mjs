// A pull request's title with backticks in it, drawn as characters: the workspace page's heading and the Workspaces rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compile, mount, read, stub, Vue } from './sfc-mount-rig.mjs';

const TitleWords = compile('components/TitleWords.vue', { UiCode: stub('UiCode', { tag: 'code' }) });

test('what is between backticks is code, everything else as it is written', () => {
  for (const [text, html] of [
    ['Remove `resourceTypes` from the `shell` store', 'Remove <code>resourceTypes</code> from the <code>shell</code> store'],
    ['`only`', '<code>only</code>'], ['No code <b>', 'No code &lt;b&gt;'], ['One ` alone', 'One ` alone'], ['', ''],
  ]) {
    const at = mount(() => Vue.h(TitleWords, { text }));
    const said = at.host.innerHTML.replace(/<!--.*?-->/g, '').replace(/<code[^>]*>/g, '<code>');

    assert.equal(said, html);
    at.unmount();
  }
});

test('the workspace page and the Workspaces rows draw their titles with it', () => {
  assert.match(read('components/WorkspaceRail.vue'), /<UiHeading :level="1">\n\s+<TitleWords :text="title" \/>/);
  assert.match(read('pages/WorkspacesPage.vue'), /<TitleWords :text="row\.title" \/>/);
});

test('My Work draws them with it too: a card, a row of a list, and what First steps suggests', () => {
  assert.match(read('components/home/widgets/NextUpWidget.vue'), /<TitleWords :text="cardTitle\(item\)" \/>/);
  assert.match(read('components/home/WorkRow.vue'), /<TitleWords :text="shownTitle" \/>/);
  assert.match(read('components/home/widgets/FirstSteps.vue'), /<TitleWords :text="row\.item\.title" \/>/);
});
