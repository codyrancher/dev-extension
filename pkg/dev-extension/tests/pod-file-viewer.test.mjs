// The file viewer's reads (components/PodFileViewer.vue): what is drawn, and what Download saves, is the file named above
// it, whichever read answers last; a file that is not text says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(PKG, 'components/PodFileViewer.vue'), 'utf8');
const script = /<script>\n([\s\S]*?)\n<\/script>/.exec(source)[1];
const base64 = (bytes) => Buffer.from(bytes).toString('base64');

/** The component's own data and methods, over a pod whose answers the test lets go one by one. */
function viewer(first) {
  const waiting = {};
  const asked = (kind) => (_target, file) => new Promise((resolve, reject) => {
    waiting[`${ kind } ${ file }`] = { resolve, reject };
  });
  const names = [...script.matchAll(/import (?:\{([^}]*)\}|(\w+)) from/g)].flatMap((m) => (m[1] || m[2]).split(',').map((n) => n.trim()).filter(Boolean));
  const given = {
    statPodPath: asked('stat'), listPodDir: asked('list'), readPodFileBase64: asked('read'), readLook: () => ({ files: 'raw' }),
  };
  const component = new Function(...names, script.replace(/import [\s\S]*?from '[^']+';\n/g, '').replace('export default', 'return'))(...names.map((n) => given[n] || (() => '')));
  const vm = { pod: 'agent', path: first, target: {}, ...component.methods };

  Object.assign(vm, component.data.call(vm));
  for (const [name, get] of Object.entries(component.computed)) {
    if (/^(extension|is[A-Z])/.test(name)) {
      Object.defineProperty(vm, name, { get: () => get.call(vm) });
    }
  }

  return {
    vm,
    show(file) {
      vm.current = file;

      return vm.load();
    },
    async answer(what, value) {
      waiting[what].resolve(value);
      await new Promise((resolve) => setImmediate(resolve));
    },
    unmount: () => component.beforeUnmount.call(vm),
  };
}

test('a slow file that answers after the next one was opened fills nothing', async() => {
  const v = viewer('/w/slow.log');

  v.show('/w/slow.log');
  await v.answer('stat /w/slow.log', { kind: 'file', size: 4 });
  v.show('/w');
  await v.answer('stat /w', { kind: 'dir', size: 0 });
  await v.answer('read /w/slow.log', base64('slow'));
  assert.deepEqual([v.vm.kind, v.vm.text, v.vm.base64, v.vm.loading], ['dir', '', '', true], 'the directory is still being read');
  await v.answer('list /w', [{ name: 'slow.log', dir: false }]);
  assert.deepEqual([v.vm.entries.length, v.vm.base64, v.vm.loading, v.vm.error], [1, '', false, '']);
});

test('a file read after the viewer closed makes no object URL, which nothing would let go of', async() => {
  const v = viewer('/w/shot.png');

  v.show('/w/shot.png');
  await v.answer('stat /w/shot.png', { kind: 'file', size: 4 });
  v.unmount();
  await v.answer('read /w/shot.png', base64('data'));
  assert.equal(v.vm.blobUrl, '');
});

test('a file that is not text says so and can still be downloaded; one that is nearly UTF-8 is drawn', async() => {
  const v = viewer('/w/out.tgz');

  v.show('/w/out.tgz');
  await v.answer('stat /w/out.tgz', { kind: 'file', size: 4 });
  await v.answer('read /w/out.tgz', base64([0x1f, 0x8b, 0x08, 0x00, 0xff]));
  assert.deepEqual([v.vm.error, v.vm.text, !!v.vm.base64], ['This file is not text. Download it to open it.', '', true]);
  v.show('/w/latin.txt');
  await v.answer('stat /w/latin.txt', { kind: 'file', size: 4 });
  await v.answer('read /w/latin.txt', base64([0x63, 0x61, 0x66, 0xe9]));
  assert.deepEqual([v.vm.error, v.vm.text], ['', 'caf\ufffd']);
});
