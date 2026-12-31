// The file viewer's reads, navigation history, sibling cycling, and Mouse 4/5 handling
// (components/PodFileViewer.vue): what is drawn, and what Download saves, is the file named above
// it, whichever read answers last; a file that is not text says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as podFileNav from '../pod-file-nav.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(PKG, 'components/PodFileViewer.vue'), 'utf8');
const script = /<script>\n([\s\S]*?)\n<\/script>/.exec(source)[1];
const base64 = (bytes) => Buffer.from(bytes).toString('base64');

/** The component's own data, computeds, and methods over a pod whose answers the test releases one by one. */
function viewer(first) {
  const waiting = {};
  const asked = (kind) => (_target, file) => new Promise((resolve, reject) => {
    waiting[`${ kind } ${ file }`] = { resolve, reject };
  });
  const names = [...script.matchAll(/import (?:\{([^}]*)\}|(\w+)) from/g)].flatMap((m) => (m[1] || m[2]).split(',').map((n) => n.trim()).filter(Boolean));
  const given = {
    ...podFileNav,
    statPodPath:        asked('stat'),
    listPodDir:         asked('list'),
    listPodDirDetailed: asked('list'),
    readPodFileBase64:  asked('read'),
    readLook:           () => ({ files: 'raw' }),
  };
  const component = new Function(...names, script.replace(/import [\s\S]*?from '[^']+';\n/g, '').replace('export default', 'return'))(...names.map((n) => given[n] || (() => '')));
  const vm = { pod: 'agent', path: first, target: {} };

  for (const [name, fn] of Object.entries(component.methods)) {
    vm[name] = fn.bind(vm);
  }

  Object.assign(vm, component.data.call(vm));
  for (const [name, get] of Object.entries(component.computed)) {
    if (name !== 'target') {
      Object.defineProperty(vm, name, { get: () => get.call(vm) });
    }
  }

  return {
    vm,
    waiting,
    show(file) {
      vm.current = file;

      return vm.load();
    },
    async answer(what, value) {
      waiting[what].resolve(value);
      await new Promise((resolve) => setImmediate(resolve));
    },
    mount:   () => component.mounted.call(vm),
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

test('opening a folder, stepping Next/Next through files, and going Back returns straight to the folder', async() => {
  const v = viewer('/mocks');

  v.show('/mocks');
  await v.answer('stat /mocks', { kind: 'dir', size: 0 });
  await v.answer('list /mocks', [
    { name: 'sub', dir: true, size: 4096 },
    { name: 'a.png', dir: false, size: 100 },
    { name: 'b.png', dir: false, size: 200 },
    { name: 'c.png', dir: false, size: 300 },
  ]);
  assert.equal(v.vm.canBack, false);
  assert.equal(v.vm.canForward, false);

  v.vm.open({ name: 'a.png', dir: false });
  assert.equal(v.vm.current, '/mocks/a.png');
  assert.equal(v.vm.canBack, true);

  v.vm.scale = 2.5;
  v.vm.load();
  assert.equal(v.vm.scale, 1, 'load resets zoom scale');
  await v.answer('stat /mocks/a.png', { kind: 'file', size: 100 });
  assert.deepEqual(v.vm.siblings, {
    index: 0, total: 3, prev: '/mocks/c.png', next: '/mocks/b.png',
  });

  v.vm.stepSibling(1);
  assert.equal(v.vm.current, '/mocks/b.png');
  v.vm.stepSibling(1);
  assert.equal(v.vm.current, '/mocks/c.png');

  v.vm.goBack();
  assert.equal(v.vm.current, '/mocks', 'Back after sibling cycling returns directly to the directory');
  assert.equal(v.vm.canBack, false);
  assert.equal(v.vm.canForward, true);

  v.vm.goForward();
  assert.equal(v.vm.current, '/mocks/c.png', 'Forward returns to the last viewed sibling');
});

test('direct file open lazily loads parent directory so Prev/Next appears', async() => {
  const v = viewer('/mocks/b.txt');

  v.show('/mocks/b.txt');
  await v.answer('stat /mocks/b.txt', { kind: 'file', size: 10 });
  await v.answer('read /mocks/b.txt', base64('hello'));
  assert.equal(v.vm.siblings.total, 0, 'before parent listing arrives');

  await v.answer('list /mocks', [
    { name: 'a.txt', dir: false, size: 5 },
    { name: 'b.txt', dir: false, size: 10 },
  ]);
  assert.deepEqual(v.vm.siblings, {
    index: 1, total: 2, prev: '/mocks/a.txt', next: '/mocks/a.txt',
  });
});

test('Mouse 4/5 and keyboard shortcuts navigate and clean up listeners on unmount', () => {
  const listeners = new Map();
  const prevWindow = globalThis.window;

  globalThis.window = {
    addEventListener(type, fn, opts) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);

      listeners.set(`${ type }:${ cap }`, fn);
    },
    removeEventListener(type, fn, opts) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${ type }:${ cap }`;

      if (listeners.get(key) === fn) {
        listeners.delete(key);
      }
    },
  };

  try {
    const v = viewer('/mocks');

    v.mount();
    assert.ok(listeners.has('mousedown:true'));
    assert.ok(listeners.has('mouseup:true'));
    assert.ok(listeners.has('auxclick:true'));
    assert.ok(listeners.has('keydown:true'));

    v.vm.go('/mocks/a.txt');
    v.vm.kind = 'file';
    v.vm.dirCache = { '/mocks': [{ name: 'a.txt', dir: false }, { name: 'b.txt', dir: false }] };

    const makeEvent = (type, props) => {
      const ev = {
        type, prevented: false, stopped: false,
        preventDefault() {
          this.prevented = true;
        },
        stopPropagation() {
          this.stopped = true;
        },
        ...props,
      };

      return ev;
    };

    // Mouse 4 mousedown suppresses default without navigating twice; mouseup performs Back.
    const down4 = makeEvent('mousedown', { button: 3 });

    listeners.get('mousedown:true')(down4);
    assert.equal(down4.prevented, true);
    assert.equal(down4.stopped, true);
    assert.equal(v.vm.current, '/mocks/a.txt');

    const up4 = makeEvent('mouseup', { button: 3 });

    listeners.get('mouseup:true')(up4);
    assert.equal(up4.prevented, true);
    assert.equal(v.vm.current, '/mocks');

    // Mouse 5 mouseup performs Forward.
    const up5 = makeEvent('mouseup', { button: 4 });

    listeners.get('mouseup:true')(up5);
    assert.equal(up5.prevented, true);
    assert.equal(v.vm.current, '/mocks/a.txt');

    // ArrowRight cycles to next sibling; ignored inside inputs and video elements.
    const inInput = makeEvent('keydown', { key: 'ArrowRight', target: { tagName: 'INPUT' } });

    listeners.get('keydown:true')(inInput);
    assert.equal(inInput.prevented, false);
    assert.equal(v.vm.current, '/mocks/a.txt');

    const inVideo = makeEvent('keydown', { key: 'ArrowRight', target: { tagName: 'VIDEO' } });

    listeners.get('keydown:true')(inVideo);
    assert.equal(inVideo.prevented, false);
    assert.equal(v.vm.current, '/mocks/a.txt');

    const rightKey = makeEvent('keydown', { key: 'ArrowRight', target: { tagName: 'DIV' } });

    listeners.get('keydown:true')(rightKey);
    assert.equal(rightKey.prevented, true);
    assert.equal(v.vm.current, '/mocks/b.txt');

    // Alt+ArrowLeft goes Back straight to /mocks.
    const altLeft = makeEvent('keydown', { key: 'ArrowLeft', altKey: true, target: { tagName: 'DIV' } });

    listeners.get('keydown:true')(altLeft);
    assert.equal(altLeft.prevented, true);
    assert.equal(v.vm.current, '/mocks');

    v.unmount();
    assert.equal(listeners.size, 0, 'all window listeners removed on beforeUnmount');
  } finally {
    globalThis.window = prevWindow;
  }
});
