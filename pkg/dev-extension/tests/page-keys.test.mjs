// End, Home, PageDown, PageUp and Space scroll every Dev page (a tester, 2026-11-29: they did nothing). A page
// scrolls in a frame of its own inside AppShell, never the document, and the browser gave up at the document when
// nothing was focused or focus was on the sidebar link that opened the page. AppShell now moves the page's scroller.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PAGE_KEYS, pageKeysLargest, pageKeysScroller, pageKeysScrolls, pageKeysTop
} from '../ui/layout/page-keys.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

// Just enough of a DOM for the module: tags, classes, attributes, the simple selectors it asks with, and a box.
function simpleMatch(el, sel) {
  const m = sel.trim().match(/^([a-z0-9]+)?((?:\.[\w-]+)*)((?:\[[^\]]+\])*)(?::not\((\[[^\]]+\])\))?$/i);

  assert.ok(m, `the fake cannot read the selector ${ sel }`);
  const [, tag, classes, attrs, not] = m;
  const attrOk = (a) => {
    const [, name, value] = a.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);

    return name in el.attrs && (value === undefined || el.attrs[name] === value);
  };

  return (!tag || el.tag === tag)
    && classes.split('.').filter(Boolean).every((c) => el.cls.includes(c))
    && (attrs.match(/\[[^\]]+\]/g) || []).every(attrOk)
    && (!not || !attrOk(not));
}

class El {
  constructor(tag, opts = {}, children = []) {
    Object.assign(this, {
      nodeType: 1, tag, cls: [], attrs: {}, overflowY: 'visible', scrollHeight: 0, clientHeight: 0, clientWidth: 0, hidden: false, isConnected: true, isContentEditable: false, parentElement: null, children
    }, opts);
    children.forEach((c) => {
      c.parentElement = this;
    });
  }

  matches(list) {
    return list.split(',').some((sel) => simpleMatch(this, sel));
  }

  closest(list) {
    for (let el = this; el; el = el.parentElement) {
      if (el.matches(list)) {
        return el;
      }
    }

    return null;
  }

  contains(node) {
    for (let el = node; el; el = el.parentElement) {
      if (el === this) {
        return true;
      }
    }

    return false;
  }

  querySelectorAll(sel) {
    const all = [];
    const walk = (el) => el.children.forEach((c) => {
      all.push(c);
      walk(c);
    });

    walk(this);

    return sel === '*' ? all : all.filter((el) => el.matches(sel));
  }

  getClientRects() {
    return this.hidden ? [] : [{}];
  }
}

const scroller = (opts, children = []) => new El('div', {
  overflowY: 'auto', scrollHeight: 2000, clientHeight: 845, clientWidth: 1150, ...opts
}, children);

function page({ modalOpen = false } = {}) {
  const n = {};

  n.input = new El('input');
  n.textarea = new El('textarea', { cls: ['ui-textarea'] });
  n.editable = new El('div', { attrs: { contenteditable: 'true' }, isContentEditable: true });
  n.code = new El('div', { cls: ['cm-content'] });
  n.cm = new El('div', { cls: ['cm-editor'] }, [n.code]);
  n.option = new El('div', { attrs: { role: 'option' } });
  n.listbox = new El('div', { attrs: { role: 'listbox' } }, [n.option]);
  n.button = new El('button');
  n.text = new El('p');
  n.innerText = new El('p');
  n.nested = scroller({ scrollHeight: 600, clientHeight: 200, clientWidth: 400 }, [n.innerText]);
  n.page = scroller({ cls: ['dev-page', 'ui-page'] }, [n.text, n.input, n.textarea, n.editable, n.cm, n.listbox, n.button, n.nested]);
  n.heading = new El('h1');
  n.tab = new El('button');
  n.main = new El('main', { overflowY: 'hidden', clientHeight: 845, clientWidth: 1190 }, [n.heading, n.tab, n.page]);
  n.wsLink = new El('a', { attrs: { href: '/ws' } });
  n.list = scroller({ scrollHeight: 1400, clientHeight: 590, clientWidth: 250 }, [n.wsLink]);
  n.myWork = new El('a', { attrs: { href: '/my-work' } });
  n.iconButton = new El('button');
  n.nav = new El('aside', { overflowY: 'hidden' }, [n.list, n.myWork, n.iconButton]);
  n.devMenu = new El('button');
  n.headerBlank = new El('div');
  n.header = new El('header', {}, [n.devMenu, n.headerBlank]);
  n.shell = new El('div', { cls: ['ui-shell'] }, [n.header, n.nav, n.main]);
  n.panelButton = new El('button');
  n.agentPanel = new El('div', { cls: ['agent-panel'] }, [n.panelButton]);
  n.close = new El('button');
  n.modalBody = scroller({ scrollHeight: 900, clientHeight: 500, clientWidth: 600 });
  n.modal = new El('div', { attrs: { role: 'dialog', 'aria-modal': 'true' }, hidden: !modalOpen }, [n.close, n.modalBody]);
  n.body = new El('body', {}, [n.shell, n.agentPanel, n.modal]);
  n.html = new El('html', {}, [n.body]);
  n.doc = {
    body: n.body, documentElement: n.html, querySelectorAll: (sel) => n.html.querySelectorAll(sel)
  };
  n.view = { getComputedStyle: (el) => ({ overflowY: el.overflowY }) };

  return n;
}

const key = (k, target, mods = {}) => ({
  key: k, target, defaultPrevented: false, isComposing: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods
});
const ask = (n, event, { pressed = null, chrome } = {}) => pageKeysScroller(event, {
  doc: n.doc, view: n.view, main: n.main, chrome: chrome || [n.nav, n.header], pressed
});

test('nothing focused and nothing pressed (a page just opened): every page key moves the page', () => {
  const n = page();

  for (const k of PAGE_KEYS) {
    assert.equal(ask(n, key(k, n.body)), n.page, `${ JSON.stringify(k) } on the body`);
  }
  assert.equal(ask(n, key(' ', n.body, { shiftKey: true })), n.page, 'Shift+Space');
  assert.equal(ask(n, key('End', n.html)), n.page, 'on the document element');
  assert.equal(ask(n, key('End', null)), n.page, 'with no target at all');
});

test('focus left on the shell\'s bars (the link or button that opened the page): the page, not the sidebar list', () => {
  const n = page();

  assert.equal(ask(n, key('End', n.wsLink)), n.page, 'a workspace link in the scrolling sidebar list');
  assert.equal(ask(n, key('PageDown', n.myWork)), n.page, 'My Work in the sidebar');
  assert.equal(ask(n, key('Home', n.devMenu)), n.page, 'the Dev menu in the header');
  assert.equal(ask(n, key(' ', n.myWork)), n.page, 'Space on a link scrolls, as it does in the browser');
  assert.equal(ask(n, key(' ', n.iconButton)), null, 'Space on a button presses it');
  assert.equal(ask(n, key(' ', n.devMenu)), null);
  // On a phone the sidebar is a drawer over the page: AppShell leaves it out of the bars while it is open.
  assert.equal(ask(n, key('End', n.myWork), { chrome: [null, n.header] }), null);
});

test('focus or the last press inside something that scrolls: left to the browser, which moves that', () => {
  const n = page();

  assert.equal(ask(n, key('End', n.body), { pressed: n.text }), null, 'page text pressed: the browser scrolls the page');
  assert.equal(ask(n, key('End', n.body), { pressed: n.innerText }), null, 'text in a nested scroller');
  assert.equal(ask(n, key('End', n.button)), null, 'a button in the page');
  assert.equal(ask(n, key('End', n.body), { pressed: n.wsLink }), null, 'a press in the sidebar list scrolls the list');
  assert.equal(ask(n, key('End', n.body), { pressed: n.headerBlank }), n.page, 'a press on the header, which scrolls nothing');
  assert.equal(ask(n, key('End', n.tab)), n.page, 'focus in the page above its scroller');
  assert.equal(ask(n, key('End', n.body), { pressed: Object.assign(new El('p'), { isConnected: false }) }), n.page, 'a press on something gone since');
});

test('what uses the keys itself keeps them: fields, editors, lists and menus, and every modifier but Space\'s Shift', () => {
  const n = page();

  for (const [what, el] of Object.entries({
    input: n.input, textarea: n.textarea, contenteditable: n.editable, codemirror: n.code, listbox: n.option
  })) {
    for (const k of PAGE_KEYS) {
      assert.equal(ask(n, key(k, el)), null, `${ JSON.stringify(k) } in ${ what }`);
    }
  }
  assert.equal(ask(n, key('End', n.body, { ctrlKey: true })), null);
  assert.equal(ask(n, key('End', n.body, { metaKey: true })), null);
  assert.equal(ask(n, key('End', n.body, { altKey: true })), null);
  assert.equal(ask(n, key('End', n.body, { shiftKey: true })), null, 'Shift+End selects');
  assert.equal(ask(n, key('End', n.body, { defaultPrevented: true })), null, 'a handler took it');
  assert.equal(ask(n, key('End', n.body, { isComposing: true })), null);
  assert.equal(ask(n, key('ArrowDown', n.body)), null);
  assert.equal(ask(n, key('j', n.body)), null);
});

test('a modal: its own scroller takes the keys, and the page behind it never does', () => {
  const n = page({ modalOpen: true });

  assert.equal(ask(n, key('PageDown', n.close)), n.modalBody, 'focus on its close button');
  assert.equal(ask(n, key('End', n.modal)), n.modalBody, 'focus on the dialog itself');
  assert.equal(ask(n, key('End', n.body)), n.modalBody, 'focus lost: the modal still');
  assert.equal(ask(n, key(' ', n.close)), null, 'Space presses its button');
  assert.equal(ask(n, key('End', n.myWork)), null, 'focus behind the modal');
});

test('outside the page and its bars (the agent panel, a terminal): the keys are left alone', () => {
  const n = page();

  assert.equal(ask(n, key('End', n.panelButton)), null);
});

test('the page\'s scroller is the largest one that can scroll, whichever primitive draws it', () => {
  const n = page();
  const view = n.view;

  assert.equal(pageKeysLargest(n.main, view), n.page);
  assert.equal(pageKeysScrolls(n.main, view), false, 'main clips and never scrolls');
  assert.equal(pageKeysScrolls(scroller({ scrollHeight: 845 }), view), false, 'nowhere to go');
  assert.equal(pageKeysScrolls(scroller({ overflowY: 'visible' }), view), false);
  assert.equal(pageKeysScrolls(scroller({ overflowY: 'scroll' }), view), true);
  assert.equal(pageKeysLargest(new El('main', {}, [new El('p')]), view), null, 'a page that fits');
});

test('where each key takes the scroller: a page is seven eighths of what shows, clamped to the ends', () => {
  const box = { scrollTop: 0, scrollHeight: 1966, clientHeight: 845 };

  assert.equal(pageKeysTop('End', false, box), 1121);
  assert.equal(pageKeysTop('Home', false, { ...box, scrollTop: 900 }), 0);
  assert.equal(pageKeysTop('PageDown', false, box), 739);
  assert.equal(pageKeysTop(' ', false, box), 739);
  assert.equal(pageKeysTop('PageDown', false, { ...box, scrollTop: 739 }), 1121, 'no further than the end');
  assert.equal(pageKeysTop('PageUp', false, { ...box, scrollTop: 1121 }), 382);
  assert.equal(pageKeysTop(' ', true, { ...box, scrollTop: 1121 }), 382, 'Shift+Space goes up');
  assert.equal(pageKeysTop('PageUp', false, { ...box, scrollTop: 100 }), 0, 'no further than the top');
});

test('AppShell, which every Dev page is drawn in, moves the page\'s scroller with the keys', () => {
  const shell = source('ui/layout/AppShell.vue');

  assert.match(shell, /import \{ pageKeysScroller, pageKeysTop \} from '\.\/page-keys\.mjs';/);
  assert.match(shell, /window\.addEventListener\('pointerdown', this\.onPagePress\);\n\s+window\.addEventListener\('keydown', this\.onPageKeyHeard, true\);/);
  assert.match(shell, /window\.removeEventListener\('pointerdown', this\.onPagePress\);\n\s+window\.removeEventListener\('keydown', this\.onPageKeyHeard, true\);\n\s+window\.removeEventListener\('keydown', this\.onPageKey\);/);
  // Heard in the capture phase, answered after every other window listener: a handler that takes the key first wins.
  assert.match(shell, /onPageKeyHeard\(\) \{\n\s+window\.removeEventListener\('keydown', this\.onPageKey\);\n\s+window\.addEventListener\('keydown', this\.onPageKey\);\n\s+\}/);
  assert.match(shell, /main: {4}this\.\$refs\.main,\n\s+chrome: {2}\[this\.drawerOpen \? null : this\.\$refs\.nav, this\.\$refs\.header\],\n\s+pressed: this\.pagePressed,/);
  assert.match(shell, /if \(!scroller\) \{\n\s+return;\n\s+\}\n\s+event\.preventDefault\(\);/);
  // A second PageDown while the first is still scrolling adds a page to where that one is going, not to where it is.
  assert.match(shell, /const onItsWay = going && going\.el === scroller && Date\.now\(\) - going\.at < 1500 && now >= Math\.min\(going\.from, going\.top\) && now <= Math\.max\(going\.from, going\.top\);\n\s+const top = pageKeysTop\(event\.key, event\.shiftKey, \{ scrollTop: onItsWay \? going\.top : now,/);
  assert.match(shell, /const still = event\.repeat \|\| window\.matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches;/);
  assert.match(shell, /scroller\.scrollTo\(\{ top, behavior: still \? 'auto' : 'smooth' \}\);/);
  assert.match(shell, /<header\n\s+v-if="[^"]+"\n\s+ref="header"/);
  assert.match(shell, /<aside\n\s+v-if="[^"]+"\n\s+ref="nav"/);
  // Inert only while a phone's nav is open over it (the nav's own tests): the keys move it otherwise.
  assert.match(shell, /<main\n\s+ref="main"\n\s+class="main-layout ui-shell__main"\n\s+:inert="\(lifted && drawerOpen\) \|\| null"\n\s+>/);
  // Nothing takes focus to make this work: no tabindex, and no focus() but ☰'s as a phone's nav closes, in the header,
  // where the keys are still the page's.
  const toggle = /focusToggle\(\) \{\n\s+this\.\$refs\.toggle\?\.querySelector\('button'\)\?\.focus\(\{ preventScroll: true \}\);\n\s+\}/;

  assert.match(shell, toggle);
  assert.doesNotMatch(shell.replace(toggle, ''), /tabindex|\.focus\(/);
  assert.equal(shell.split('this.focusToggle()').length - 1, 2, 'the nav closed, and a dialog taking its place');
  assert.doesNotMatch(shell.slice(shell.indexOf('    onPagePress(event) {')), /focusToggle/, 'and no key of the page');
});
