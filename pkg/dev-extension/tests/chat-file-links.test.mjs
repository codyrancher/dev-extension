import test from 'node:test';
import assert from 'node:assert/strict';
import { linkPaths } from '../chat-links.mjs';

test('linkPaths converts Antigravity markdown file:// links into clickable PodFileViewer links', () => {
  const input = '<p>Updated [QuickSetupModal.vue](file:///workspaces/lte-live/dashboard/pkg/dev-extension/components/QuickSetupModal.vue#L10-L20) and [<code>chat.ts</code>](file:///workspaces/lte-live/dashboard/pkg/dev-extension/chat.ts).</p>';
  const html = linkPaths(input);

  assert.match(html, /<a class="mc-chat__path" data-path="\/workspaces\/lte-live\/dashboard\/pkg\/dev-extension\/components\/QuickSetupModal\.vue" title="Open \/workspaces\/lte-live\/dashboard\/pkg\/dev-extension\/components\/QuickSetupModal\.vue">QuickSetupModal\.vue<\/a>/);
  assert.match(html, /<a class="mc-chat__path" data-path="\/workspaces\/lte-live\/dashboard\/pkg\/dev-extension\/chat\.ts" title="Open \/workspaces\/lte-live\/dashboard\/pkg\/dev-extension\/chat\.ts"><code>chat\.ts<\/code><\/a>/);
  assert.doesNotMatch(html, /file:\/\//);
});

test('linkPaths adds media thumbnails for image and video file:// links and handles bare file:// URIs', () => {
  const input = '<p>Video: [09-first-run.webm](file:///workspaces/lte-live/dashboard/e2e/artifacts/09-first-run.webm)<br>Shot: file:///workspaces/lte-live/dashboard/e2e/artifacts/shot.png</p>';
  const html = linkPaths(input);

  assert.match(html, /<span class="mc-chat__media" data-path="\/workspaces\/lte-live\/dashboard\/e2e\/artifacts\/09-first-run\.webm" data-kind="video"><\/span><a class="mc-chat__path" data-path="\/workspaces\/lte-live\/dashboard\/e2e\/artifacts\/09-first-run\.webm"/);
  assert.match(html, /<span class="mc-chat__media" data-path="\/workspaces\/lte-live\/dashboard\/e2e\/artifacts\/shot\.png" data-kind="image"><\/span><a class="mc-chat__path" data-path="\/workspaces\/lte-live\/dashboard\/e2e\/artifacts\/shot\.png"/);
});

test('linkPaths preserves plain Claude paths and never nests anchors when label is a path', () => {
  const input = '<p>Plain: /workspaces/lte-live/dashboard/README.md and linked: [/workspaces/lte-live/dashboard/package.json](file:///workspaces/lte-live/dashboard/package.json)</p>';
  const html = linkPaths(input);

  assert.match(html, /<a class="mc-chat__path" data-path="\/workspaces\/lte-live\/dashboard\/README\.md"[^>]*>\/workspaces\/lte-live\/dashboard\/README\.md<\/a>/);
  assert.equal((html.match(/<a class="mc-chat__path"/g) || []).length, 2, 'must not nest <a> inside <a>');
});
