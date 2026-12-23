// A page of this Rancher in what an agent says (W1, 0.3.10044): after making a machine workspace the agent answered with
// "[/dashboard/dev/c/_/machine-workspaces/w1dir](/dashboard/…)", and both chats drew it as text that opened nothing,
// because chat.ts made a link only of an https address. A `/dashboard` path, in a link or bare, is a link in the same
// tab now, which a chat opens through the router; `//host`, a scheme and every other path stay what they were.
//
// The markdown is chat.ts's own renderMarkdown with the real highlighter, then chat-links.mjs's linkPaths, as a chat
// draws it. ChatTurns (InlineChat's log) is compiled from its .vue file and mounted; ChatPane's log handler is the one
// its compiled component has, run on the same markup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { parse, compileScript } from '@vue/compiler-sfc';

import {
  Vue, compile, read, flush, key,
} from './sfc-mount-rig.mjs';
import { appLinkPressed, linkPaths } from '../chat-links.mjs';
import * as pin from '../chat-ask-pin.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const { h, createApp } = Vue;

/** chat.ts's markdown, cut out with the real highlighter beside it (chat.ts itself imports more than node can load). */
async function markdown() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-links-'));
  const chat = read('chat.ts');
  const hl = read('highlight.ts').replace("from 'highlight.js/lib/common';", `from '${ pathToFileURL(require.resolve('highlight.js/lib/common')).href }';`);

  fs.writeFileSync(path.join(dir, 'highlight.ts'), hl);
  fs.writeFileSync(path.join(dir, 'md.ts'), [
    "import { highlight } from './highlight.ts';",
    chat.slice(chat.indexOf('function escapeHtml('), chat.indexOf('// ── What the pane is asking')),
  ].join('\n'));

  return import(pathToFileURL(path.join(dir, 'md.ts')).href);
}

const { renderMarkdown } = await markdown();
const html = (text) => linkPaths(renderMarkdown(text));

/** What a chat draws for `text`, in a DOM. */
function drawn(text) {
  const box = document.createElement('div');

  box.innerHTML = html(text);

  return box;
}

const W1 = '/dashboard/dev/c/_/machine-workspaces/w1dir';

test('the agent\'s answer from W1 is one link to the page, in this tab', () => {
  const box = drawn(`Made it: [${ W1 }](${ W1 })`);
  const links = [...box.querySelectorAll('a')];

  assert.equal(links.length, 1);
  assert.equal(links[0].getAttribute('href'), W1);
  assert.equal(links[0].textContent, W1);
  assert.ok(links[0].hasAttribute('data-app-link'));
  assert.equal(links[0].getAttribute('target'), null, 'not a new tab');
  assert.deepEqual(links[0].getAttributeNames().sort(), ['data-app-link', 'href']);
});

test('a link to /dashboard itself, or with a query or a fragment, is one too; the query keeps its &', () => {
  for (const [text, href] of [
    ['[home](/dashboard)', '/dashboard'],
    ['[mine](/dashboard?tab=mine&rows=5)', '/dashboard?tab=mine&rows=5'],
    ['[top](/dashboard#top)', '/dashboard#top'],
    ['[mine](/dashboard/dev/c/_/workspaces?tab=mine&rows=5)', '/dashboard/dev/c/_/workspaces?tab=mine&rows=5'],
  ]) {
    const links = [...drawn(text).querySelectorAll('a[data-app-link]')];

    assert.deepEqual(links.map((a) => a.getAttribute('href')), [href], text);
  }
});

test('a bare /dashboard path is a link, as a bare https address is, without the stop that ends its sentence', () => {
  const box = drawn(`Open ${ W1 }. Or (see /dashboard/dev/c/_/my-work), or (/dashboard/dev/c/_/strata), or ${ W1 }?`);
  const links = [...box.querySelectorAll('a[data-app-link]')];

  assert.deepEqual(links.map((a) => [a.getAttribute('href'), a.textContent]), [
    [W1, W1], ['/dashboard/dev/c/_/my-work', '/dashboard/dev/c/_/my-work'], ['/dashboard/dev/c/_/strata', '/dashboard/dev/c/_/strata'], [W1, W1],
  ]);
  assert.equal(box.textContent, `Open ${ W1 }. Or (see /dashboard/dev/c/_/my-work), or (/dashboard/dev/c/_/strata), or ${ W1 }?`);
});

test('a path in a link\'s own words is that link\'s: no link inside a link', () => {
  for (const [text, href] of [
    [`[see ${ W1 }](${ W1 })`, W1],
    [`[see ${ W1 } there](https://github.com/o/r/pull/41)`, 'https://github.com/o/r/pull/41'],
  ]) {
    const box = drawn(text);

    assert.deepEqual([...box.querySelectorAll('a')].map((a) => a.getAttribute('href')), [href], text);
    assert.equal(box.querySelector('a a'), null, text);
  }
});

test('in code a path stays code, and after it a path is a link again', () => {
  const box = drawn(`Run \`open ${ W1 }\` or open /dashboard/dev/c/_/my-work\n\n\`\`\`\n${ W1 }\n\`\`\``);

  assert.deepEqual([...box.querySelectorAll('a')].map((a) => a.getAttribute('href')), ['/dashboard/dev/c/_/my-work']);
  assert.equal(box.querySelectorAll('code a').length, 0);
  assert.equal(box.querySelectorAll('code').length, 2);
});

test('another host, a scheme, a quote and any other path stay text', () => {
  for (const text of [
    '[a](//evil.invalid/dashboard)',
    '[a](/dashboard//evil.invalid)',
    '[a](javascript:alert(1))',
    '[a](data:text/html,hi)',
    '[a](/dashboards/x)',
    '[a](/dashboardx)',
    '[a](/v3/users)',
    'bare //evil.invalid/dashboard',
    'bare /dashboard//evil.invalid',
    'bare /dashboards/x',
    'mid-word a/dashboard/x',
  ]) {
    const box = drawn(text);

    assert.equal(box.querySelectorAll('a[href]').length, 0, text);
    assert.equal(box.textContent, text, text);
  }
  // A quote cannot end the address and start an attribute.
  const [quoted] = drawn('[a](/dashboard/"onmouseover="x)').querySelectorAll('a');

  assert.deepEqual(quoted.getAttributeNames().sort(), ['data-app-link', 'href']);
  assert.equal(quoted.getAttribute('href'), '/dashboard/"onmouseover="x');
});

test('a file path is still the file viewer\'s, and external links are as they were', () => {
  const file = drawn('[notes](/workspace/notes.md) and /workspace/notes.md');

  assert.equal(file.querySelectorAll('a[href]').length, 0);
  assert.deepEqual([...file.querySelectorAll('a[data-path]')].map((a) => a.dataset.path), ['/workspace/notes.md', '/workspace/notes.md']);
  assert.equal(
    html('[the PR](https://github.com/o/r/pull/41) and https://e.invalid/dashboard/x'),
    '<p><a href="https://github.com/o/r/pull/41" target="_blank" rel="noopener noreferrer">the PR</a> and '
      + '<a href="https://e.invalid/dashboard/x" target="_blank" rel="noopener noreferrer">https://e.invalid/dashboard/x</a></p>',
  );
});

/* ── The press ─────────────────────────────────────────────────────────────────────────────────────────────────── */

function router(push = () => Promise.resolve()) {
  const pushed = [];

  return {
    pushed,
    push: (to) => {
      pushed.push(to);

      return push(to);
    },
  };
}

const clickOn = (target, init = {}) => new window.MouseEvent('click', {
  bubbles: true, cancelable: true, button: 0, ...init,
});

/**
 * A click on `target`, seen by a log's handler on `box` as it bubbles: what appLinkPressed answered, and whether the
 * browser would then follow the address. jsdom cannot follow it, so the test stops it afterwards.
 */
function pressOn(box, target, r, init = {}) {
  const seen = {};
  const log = (e) => {
    seen.answer = appLinkPressed(e, r);
  };
  const after = (e) => {
    seen.prevented = e.defaultPrevented;
    e.preventDefault();
  };

  box.addEventListener('click', log);
  box.addEventListener('click', after);
  target.dispatchEvent(clickOn(target, init));
  box.removeEventListener('click', log);
  box.removeEventListener('click', after);

  return seen;
}

// The logs import it from chat.ts, which node cannot load whole.
test('chat.ts hands the press on, as ChatPane and ChatTurns import it from there', () => {
  assert.match(read('chat.ts'), /\nexport \{[^}]*\bappLinkPressed\b[^}]*\} from '\.\/chat-links\.mjs';\n/);
});

test('a press on a page link goes there through the router, and the browser does not load it', () => {
  const box = drawn(`[**the** workspace](${ W1 }) and [home](/dashboard)`);
  const [link, home] = box.querySelectorAll('a[data-app-link]');
  const r = router();

  for (const [target, path] of [[link.querySelector('strong'), '/dev/c/_/machine-workspaces/w1dir'], [home, '/']]) {
    assert.deepEqual(pressOn(box, target, r), { answer: true, prevented: true });
    assert.equal(r.pushed.at(-1), path);
  }
});

test('a press for a new tab or window, on another link, or with no router is the browser\'s', () => {
  const box = drawn(`[w](${ W1 }) [gh](https://github.com/o/r) /workspace/notes.md`);
  const [link, external, file] = box.querySelectorAll('a');
  const r = router();

  for (const [target, init] of [
    [link, { metaKey: true }], [link, { ctrlKey: true }], [link, { shiftKey: true }], [link, { altKey: true }], [link, { button: 1 }],
    [external, {}], [file, {}], [box, {}],
  ]) {
    assert.deepEqual(pressOn(box, target, r, init), { answer: false, prevented: false }, JSON.stringify(init));
  }
  assert.deepEqual(pressOn(box, link, undefined), { answer: false, prevented: false }, 'without a router the address opens it');
  assert.deepEqual(r.pushed, []);
});

test('a refused navigation is not an unhandled rejection', async() => {
  const unhandled = [];
  const note = (e) => unhandled.push(e);

  process.on('unhandledRejection', note);
  try {
    const box = drawn(`[w](${ W1 })`);

    assert.equal(pressOn(box, box.querySelector('a'), router(() => Promise.reject(new Error('guard said no')))).answer, true);
    await new Promise((resolve) => setTimeout(resolve, 10));
  } finally {
    process.off('unhandledRejection', note);
  }
  assert.deepEqual(unhandled, []);
});

/* ── ChatTurns, mounted ────────────────────────────────────────────────────────────────────────────────────────── */

/** A ui/ stand-in: its slots in order, its DOM attributes and listeners kept. */
function primitive(name) {
  return {
    name,
    inheritAttrs: false,
    render() {
      const attrs = { 'data-ui': name };

      for (const [k, value] of Object.entries(this.$attrs)) {
        if (/^(data-|aria-|on[A-Z])/.test(k)) {
          attrs[k] = value;
        }
      }

      return h('div', attrs, Object.values(this.$slots).map((fn) => fn()).flat());
    },
  };
}

/** `<script setup lang="ts">` ChatTurns as the build compiles it, its imports handed in. */
function chatTurns() {
  const file = 'components/chat/ChatTurns.vue';
  const { descriptor } = parse(read(file), { filename: path.basename(file), sourceMap: false });
  const script = compileScript(descriptor, {
    id: 'app-links', inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main',
  });
  let code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;

  code = code.replace(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => (what.startsWith('{')
    ? `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });`
    : `const ${ what } = __dep(${ JSON.stringify(from) }).default;`)).replace('export default _sfc_main;', 'return _sfc_main;');
  const deps = {
    vue:                      Vue,
    '../../ui':               new Proxy({}, { get: (_, name) => primitive(String(name)) }),
    // A turn as ChatTurn draws its text: the HTML, in the page.
    './ChatTurn.vue':         { default: { props: ['turn'], render() { return h('article', { 'data-turn': this.turn.key, innerHTML: this.turn.html }); } } },
    './SubagentStrip.vue':    { default: { render: () => h('div') } },
    '../../chat':             { thumbInto: () => {}, appLinkPressed },
    '../../design/narrow':    { isNarrow: () => false },
    '../../chat-ask-pin.mjs': pin,
  };

  // eslint-disable-next-line no-new-func
  return new Function('__dep', code)((from) => {
    if (!(from in deps)) {
      throw new Error(`ChatTurns imports ${ from }`);
    }

    return deps[from];
  });
}

async function mountTurns(text) {
  const r = router();
  const paths = [];
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = createApp({
    render: () => h(chatTurns(), {
      turns: [{ key: 't1', role: 'assistant', html: html(text) }], grew: 0, restarted: 0, onPath: (p) => paths.push(p),
    }),
  });

  app.config.globalProperties.$router = r;
  app.mount(host);
  await flush();

  return {
    host, r, paths, unmount: () => app.unmount(),
  };
}

test('in a mounted turn, pressing the link routes to the page without loading it; Enter on it does too', async() => {
  const { host, r, unmount } = await mountTurns(`Made it: [${ W1 }](${ W1 })`);
  const link = host.querySelector('[data-turn="t1"] a[data-app-link]');
  const event = clickOn(link);

  link.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true, 'the browser does not follow the address');
  assert.deepEqual(r.pushed, ['/dev/c/_/machine-workspaces/w1dir']);
  assert.equal(key(link, 'Enter').defaultPrevented, true);
  assert.deepEqual(r.pushed, ['/dev/c/_/machine-workspaces/w1dir', '/dev/c/_/machine-workspaces/w1dir']);
  unmount();
});

test('in a mounted turn, a ctrl-press is the browser\'s, and a file path still opens the viewer', async() => {
  const { host, r, paths, unmount } = await mountTurns(`[w](${ W1 }) and /workspace/notes.md`);
  let followed = null;

  // After the log's handler: whether the browser would follow the address (jsdom cannot).
  host.addEventListener('click', (e) => {
    followed = !e.defaultPrevented;
    e.preventDefault();
  }, { once: true });
  host.querySelector('a[data-app-link]').dispatchEvent(clickOn(host.querySelector('a[data-app-link]'), { ctrlKey: true }));
  assert.equal(followed, true);
  const file = clickOn(host.querySelector('a[data-path]'));

  host.querySelector('a[data-path]').dispatchEvent(file);
  assert.equal(file.defaultPrevented, true);
  assert.deepEqual([r.pushed, paths], [[], ['/workspace/notes.md']]);
  unmount();
});

/* ── ChatPane's log ────────────────────────────────────────────────────────────────────────────────────────────── */

/** ChatPane compiled, every import a stand-in but the press (the rig reads an import with a comment after it as part of the next). */
function chatPane() {
  const file = 'components/ChatPane.vue';
  const source = read(file).replace(/^(import [^\n]*';) \/\/[^\n]*$/gm, '$1');
  const { descriptor } = parse(source, { filename: path.basename(file) });
  const names = (descriptor.script.content.match(/^import[\s\S]*?from '[^']+';$/gm) || []).flatMap((line) => {
    const inner = /\{([\s\S]*)\}/.exec(line);
    const head = /^import\s+(\w+)/.exec(line);

    return [...(head ? [head[1]] : []), ...(inner ? inner[1].split(',').map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean) : [])];
  });
  assert.ok(names.includes('appLinkPressed'), 'ChatPane imports the press');

  return compile(file, { ...Object.fromEntries(names.map((n) => [n, Vue[n] || {}])), appLinkPressed }, source);
}

test('ChatPane\'s log takes a press on a page link to the router, and a file path to the viewer', async() => {
  const { onLogClick } = chatPane().methods;
  const box = drawn(`[w](${ W1 }) and /workspace/notes.md`);
  const r = router();
  const pane = {
    $router: r, pathError: null, viewerPath: '', pathExists: async() => true,
  };
  box.addEventListener('click', (event) => onLogClick.call(pane, event));
  const page = clickOn(box.querySelector('a[data-app-link]'));

  box.querySelector('a[data-app-link]').dispatchEvent(page);
  await flush();
  assert.equal(page.defaultPrevented, true);
  assert.deepEqual([r.pushed, pane.viewerPath], [['/dev/c/_/machine-workspaces/w1dir'], '']);
  const file = clickOn(box.querySelector('a[data-path]'));

  box.querySelector('a[data-path]').dispatchEvent(file);
  await flush();
  assert.equal(file.defaultPrevented, true);
  assert.deepEqual([r.pushed.length, pane.viewerPath], [1, '/workspace/notes.md']);
});
