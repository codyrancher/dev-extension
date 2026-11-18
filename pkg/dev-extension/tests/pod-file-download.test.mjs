// The file viewer's Download (components/PodFileViewer.vue): a file opened from a path in a chat is
// saved under its own name, as the bytes the pod gave rather than the rendered page or the highlighted
// text - otherwise a file in a pod is only reachable from a terminal in that pod.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const viewer = fs.readFileSync(path.join(PKG, 'components/PodFileViewer.vue'), 'utf8');

test('the bytes read are kept, and Download saves them under the file\'s name', () => {
  assert.match(viewer, /const base64 = await readPodFileBase64\(this\.target, this\.current\);\n\n\s+this\.base64 = base64;/);
  assert.match(viewer, /this\.text = '';\n\s+this\.dataUrl = '';\n\s+this\.base64 = '';/, 'a file opened after another starts empty');
  const download = viewer.slice(viewer.indexOf('    download() {'), viewer.indexOf('    setMode(mode) {'));

  assert.match(download, /const bytes = Uint8Array\.from\(atob\(this\.base64\), \(c\) => c\.charCodeAt\(0\)\);/);
  assert.match(download, /a\.download = this\.baseName;/);
  assert.match(download, /setTimeout\(\(\) => URL\.revokeObjectURL\(url\), 60_000\);/);
});

test('the button is in the header for a file that has loaded, and only then', () => {
  assert.match(viewer, /v-if="kind === 'file' && base64 && !loading"\n\s+type="button"\n\s+class="btn btn-sm role-tertiary pfv__download"\n\s+data-testid="pod-file-download"/);
  assert.match(viewer, /:aria-label="`Download \$\{ baseName \}`"/);
});
