// Pure navigation history, sibling cycling, file-kind/icon mapping, and PodFileViewer explorer contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatFileSize, humanSize, navBack, navCanBack, navCanForward, navCurrent, navForward, navInit, navNormalize, navPush, navReplace, podFileIcon, podFileKind, siblingCycle, siblingFiles, siblingStep,
} from '../pod-file-nav.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const viewerSource = fs.readFileSync(path.join(PKG, 'components/PodFileViewer.vue'), 'utf8');

/** Verified Rancher 2.16 HOST_ICONS (mirrors tests/trust-story.test.mjs). */
const HOST_ICONS = new Set(('icon-actions icon-ai icon-alert icon-anchor icon-apps icon-archive icon-backup icon-checkmark icon-chevron-down '
  + 'icon-chevron-left icon-chevron-right icon-chevron-up icon-close icon-code icon-comment icon-commit icon-compass icon-copy icon-delete '
  + 'icon-document icon-download icon-edit icon-error icon-external-link icon-file icon-flask icon-folder icon-fork icon-gear icon-git '
  + 'icon-github icon-globe icon-hide icon-history icon-home icon-info icon-keyboard icon-list-flat icon-list-grouped icon-lock icon-menu '
  + 'icon-minus icon-pause icon-pin icon-play icon-plus icon-refresh icon-search icon-send icon-show icon-snapshot icon-star icon-stop '
  + 'icon-terminal icon-trash icon-upload icon-user icon-user-check icon-warning').split(' '));

test('navNormalize trims trailing slashes and preserves root', () => {
  assert.equal(navNormalize('/workspaces/demo/'), '/workspaces/demo');
  assert.equal(navNormalize('/workspaces/demo///'), '/workspaces/demo');
  assert.equal(navNormalize('/'), '/');
  assert.equal(navNormalize('///'), '/');
  assert.equal(navNormalize(''), '');
});

test('history stack: push, dedup, back, forward, forward truncation, and replace', () => {
  let state = navInit('/mocks/');

  assert.equal(navCurrent(state), '/mocks');
  assert.equal(navCanBack(state), false);
  assert.equal(navCanForward(state), false);

  // Pushing the same normalized path is a no-op.
  assert.equal(navPush(state, '/mocks'), state);

  state = navPush(state, '/mocks/a.png');
  assert.equal(navCurrent(state), '/mocks/a.png');
  assert.equal(navCanBack(state), true);
  assert.equal(navCanForward(state), false);

  // Replace swaps the active entry without growing the stack (used by Prev/Next).
  state = navReplace(state, '/mocks/b.png');
  state = navReplace(state, '/mocks/c.png');
  assert.deepEqual(state.entries, ['/mocks', '/mocks/c.png']);
  assert.equal(navCurrent(state), '/mocks/c.png');

  // Back returns straight to /mocks.
  state = navBack(state);
  assert.equal(navCurrent(state), '/mocks');
  assert.equal(navCanBack(state), false);
  assert.equal(navCanForward(state), true);

  // Forward returns to /mocks/c.png.
  state = navForward(state);
  assert.equal(navCurrent(state), '/mocks/c.png');
  assert.equal(navCanForward(state), false);

  // Going Back and pushing a new path truncates the old forward branch.
  state = navBack(state);
  state = navPush(state, '/mocks/notes.md');
  assert.deepEqual(state.entries, ['/mocks', '/mocks/notes.md']);
  assert.equal(navCanForward(state), false);
});

test('siblingFiles filters directories and sorts naturally; siblingStep wraps around by default', () => {
  const entries = [
    { name: 'z-dir', dir: true },
    { name: 'img-10.png', dir: false },
    { name: 'img-2.png', dir: false },
    { name: 'img-1.png', dir: false },
  ];

  const files = siblingFiles(entries);

  assert.deepEqual(files.map((e) => e.name), ['img-1.png', 'img-2.png', 'img-10.png']);

  // Forward wrap from last -> first.
  assert.deepEqual(siblingStep(files, '/mocks/img-10.png', 1), {
    path: '/mocks/img-1.png', index: 0, total: 3,
  });

  // Backward wrap from first -> last.
  assert.deepEqual(siblingStep(files, '/mocks/img-1.png', -1), {
    path: '/mocks/img-10.png', index: 2, total: 3,
  });

  // Non-wrapping returns null at boundaries.
  assert.equal(siblingStep(files, '/mocks/img-1.png', -1, { wrap: false }), null);
  assert.equal(siblingStep(files, '/mocks/img-10.png', 1, { wrap: false }), null);

  // Single-file directory returns null / hides cycling.
  assert.equal(siblingStep([{ name: 'only.png', dir: false }], '/mocks/only.png', 1), null);
  assert.deepEqual(siblingCycle([{ name: 'only.png', dir: false }], '/mocks/only.png'), {
    index: 0, total: 1, prev: null, next: null,
  });
});

test('podFileKind, podFileIcon (HOST_ICONS only), and formatFileSize', () => {
  const cases = [
    ['archive', true, 'dir', 'icon-folder'],
    ['shot.png', false, 'image', 'icon-snapshot'],
    ['demo.webm', false, 'video', 'icon-play'],
    ['clip.mp3', false, 'audio', 'icon-play'],
    ['notes.md', false, 'markdown', 'icon-document'],
    ['spec.pdf', false, 'pdf', 'icon-document'],
    ['server.mjs', false, 'code', 'icon-code'],
    ['README', false, 'file', 'icon-file'],
  ];

  for (const [name, dir, expectedKind, expectedIcon] of cases) {
    const kind = podFileKind(name, dir);
    const icon = podFileIcon(kind);

    assert.equal(kind, expectedKind, `${ name } kind`);
    assert.equal(icon, expectedIcon, `${ name } icon`);
    assert.ok(HOST_ICONS.has(icon), `${ icon } must be in HOST_ICONS`);
  }

  assert.equal(formatFileSize(512), '512 B');
  assert.equal(humanSize(2048), '2 KB');
  assert.equal(formatFileSize(1536), '1.5 KB');
});

test('PodFileViewer uses only HOST_ICONS, UiRowTable, breadcrumbs, navReplace, and Mouse 4/5 cleanup', () => {
  const icons = [...viewerSource.matchAll(/icon-[a-z0-9-]+/g)].map((m) => m[0]);

  assert.ok(icons.length > 0);
  for (const icon of icons) {
    assert.ok(HOST_ICONS.has(icon), `PodFileViewer uses non-host icon: ${ icon }`);
  }

  assert.match(viewerSource, /<UiRowTable\b/);
  assert.match(viewerSource, /data-testid="pod-file-crumbs"/);
  assert.match(viewerSource, /data-testid="pod-file-back"/);
  assert.match(viewerSource, /data-testid="pod-file-forward"/);
  assert.match(viewerSource, /data-testid="pod-file-up"/);
  assert.match(viewerSource, /data-testid="pod-file-prev"/);
  assert.match(viewerSource, /data-testid="pod-file-next"/);
  assert.match(viewerSource, /data-testid="pod-file-pos"/);
  assert.match(viewerSource, /navReplace\(this\.nav, next\)/);
  assert.match(viewerSource, /removeEventListener\('mouseup', this\.onMouseNav, \{ capture: true \}\)/);
  assert.match(viewerSource, /mixins:\s*\[NarrowMixin\]/);
  assert.match(viewerSource, /<Stack\n\s+v-if="narrow"\n\s+gap="1"\n\s+>\n\s+<Row\n\s+gap="2"\n\s+align="center"\n\s+justify="between"\n\s+>/);
  assert.match(viewerSource, /<Box\n\s+fill\n\s+min-width="0"\n\s+>[\s\S]*?<UiText\n\s+mono\n\s+size="sm"\n\s+truncate\n\s+:title="row\.name"\n\s+>/);
});
