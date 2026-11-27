#!/usr/bin/env node
// The contrast audit of Dev's pages and surfaces in Rancher's light and dark themes (2026-11-27).
//
// It opens a tab of its own (an isolated browser context in the shared browser), signs in with a
// temporary token it deletes afterwards, and walks each route and surface in each theme. The theme is
// switched with `prefs/load` in that tab's memory: nothing is written to a cookie or to the account.
// On each it measures, with WCAG 2.x's formulas (the same as design/theme-math.mjs):
//   - text: every visible text run against the ground it is composited on, 4.5:1 (3:1 for large text),
//     sweeping the view's scroller from top to bottom;
//   - controls: a chip, input, textarea, select, tab or boxed button whose fill or border reaches 3:1
//     against what is behind it (WCAG 1.4.11), or a field inside a container whose edge does;
//   - islands: a surface over 6000px² far darker than a light page or far lighter than a dark one;
//   - with `--focus N`, focus rings: N real Tab presses on each page, every ring 3:1 on its ground;
//   - with `--switch`, a theme switch with things open (the pull request view, a discussion, a menu, the
//     drawer and its terminal), by the pref and by the system's scheme under `auto`: each ground must be
//     the new theme's within a second.
// It exits non-zero on any failure, and writes the whole report as JSON.
//
// Usage:
//   node e2e/theme-contrast.mjs [--themes light,dark] [--surfaces my-work,pr-files,...] [--workspace lte-issue-13537]
//                               [--mobile] [--channel live] [--hold] [--focus 40] [--out e2e/artifacts/theme-contrast]
//   node e2e/theme-contrast.mjs --print-audit    # the in-page audit, to paste into a browser's console
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openCdpBrowser, sleep } from './lib/cdp-driver.mjs';
import { holdPreferenceWrites } from './lib/hold-prefs.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * The audit, as it runs in the page: `window.__themeAudit`. Serialized from here, so it is one source for
 * the script and for a console (`--print-audit`).
 */
function installAudit() {
  const cv = document.createElement('canvas');

  cv.width = cv.height = 1;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  // Any CSS color the browser can paint, as [r, g, b, a]: color-mix(), color(srgb …), names.
  const rgba = (c) => {
    if (!c || c === 'transparent') {
      return [0, 0, 0, 0];
    }
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;

    return [d[0], d[1], d[2], d[3] / 255];
  };
  const over = (top, bot) => {
    const a = top[3];

    return [top[0] * a + bot[0] * (1 - a), top[1] * a + bot[1] * (1 - a), top[2] * a + bot[2] * (1 - a), 1];
  };
  const lum = (c) => {
    const f = (v) => {
      const x = v / 255;

      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };

    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const ratio = (a, b) => {
    const x = lum(a);
    const y = lum(b);

    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const hex = (c) => `#${ c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('') }`;
  // The ground under an element: every ancestor's background composited, down to the page.
  const groundOf = (el) => {
    const layers = [];
    let image = false;

    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);

      if (s.backgroundImage && s.backgroundImage !== 'none' && !/gradient/.test(s.backgroundImage)) {
        image = true;
      }
      const c = rgba(s.backgroundColor);

      if (c[3] > 0) {
        layers.push(c);
        if (c[3] >= 0.99) {
          break;
        }
      }
    }
    let out = rgba(getComputedStyle(document.body).backgroundColor);

    if (out[3] < 1) {
      out = [255, 255, 255, 1];
    }
    for (const l of layers.reverse()) {
      out = over(l, out);
    }

    return { c: out, image };
  };
  const opacityOf = (el) => {
    const b = el.getBoundingClientRect();

    if (b.width < 2 || b.height < 2 || b.bottom < 0 || b.top > innerHeight || b.right < 0 || b.left > innerWidth) {
      return 0;
    }
    const s = getComputedStyle(el);

    if (s.visibility === 'hidden' || s.display === 'none') {
      return 0;
    }
    let o = 1;

    for (let e = el; e; e = e.parentElement) {
      o *= Number(getComputedStyle(e).opacity);
    }

    return o > 0.05 ? o : 0;
  };
  const describe = (el) => {
    const cls = typeof el.className === 'string' ? el.className.split(/\s+/).filter((c) => c && !/^data-v/.test(c)).slice(0, 2).join('.') : '';
    let host = '';

    for (let e = el; e; e = e.parentElement) {
      const m = (typeof e.className === 'string' ? e.className : '').match(/\b(ui-[a-z-]+|dev-[a-z-]+|mc-[a-z-]+|strata-[a-z-]+|cv|pfv)\b/);

      if (m) {
        host = m[1];
        break;
      }
    }

    return `${ el.tagName.toLowerCase() }${ cls ? `.${ cls }` : '' }${ host && !cls.includes(host) ? ` in .${ host }` : '' }`;
  };
  // Not ours to judge: the live build's own pill, the terminal's canvas, and what is disabled on purpose.
  const exempt = (el) => el.closest('#dev-channel-pill, .xterm, [disabled], [aria-disabled="true"], .disabled');
  const group = (list, key) => {
    const g = new Map();

    for (const f of list) {
      const k = key(f);

      if (!g.has(k)) {
        g.set(k, { ...f, count: 0 });
      }
      g.get(k).count++;
    }

    return [...g.values()];
  };

  function text(root = document.body) {
    const fails = [];
    let checked = 0;

    for (const el of root.querySelectorAll('*')) {
      if (['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName) || ![...el.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim())) {
        continue;
      }
      const o = opacityOf(el);

      if (!o || exempt(el)) {
        continue;
      }
      const s = getComputedStyle(el);
      const fg = rgba(s.color);

      fg[3] *= o;
      const { c: bg, image } = groundOf(el);
      const r = ratio(over(fg, bg), bg);
      const px = parseFloat(s.fontSize);
      const large = px >= 24 || (Number(s.fontWeight) >= 700 && px >= 18.66);

      checked++;
      if (r < (large ? 3 : 4.5) && !image) {
        fails.push({
          el: describe(el), text: [...el.childNodes].filter((x) => x.nodeType === 3).map((x) => x.textContent).join('').trim().slice(0, 40), r: +r.toFixed(2), fg: hex(over(fg, bg)), bg: hex(bg), px,
        });
      }
    }

    return { checked, fails };
  }

  function controls(root = document.body) {
    const out = [];
    const edgeOf = (el, ground) => {
      const s = getComputedStyle(el);
      let best = 0;

      for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
        const w = parseFloat(s[`border${ side }Width`]) || 0;
        const c = rgba(s[`border${ side }Color`]);

        if (w > 0 && c[3] > 0.05) {
          best = Math.max(best, ratio(over(c, ground), ground));
        }
      }

      return best;
    };

    // AC 11's controls: chips, fields, cards that are buttons, and buttons that draw a fill or an edge. A tab
    // or a nav row is told by its words and its own state marks (the current row's accent bar), not by a box.
    for (const el of root.querySelectorAll('button, input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, select, .ui-chip')) {
      // A subtle chip is drawn borderless on purpose, like a text button: its words or its glyph say what it
      // is, and its state (the Focus deck's current card) is in what it holds.
      if (!opacityOf(el) || exempt(el) || el.matches('[role=tab], [role=menuitem], [role=option], .ui-nav-item, .ui-chip--subtle')) {
        continue;
      }
      const s = getComputedStyle(el);
      const ground = groundOf(el.parentElement || document.body).c;
      const ownFill = rgba(s.backgroundColor);
      const rFill = ratio(over(ownFill, ground), ground);
      const rEdge = edgeOf(el, ground);
      const field = /INPUT|TEXTAREA|SELECT/.test(el.tagName);
      // A boxed control: one that draws a fill or an edge around itself. A text button (a link, an icon) is judged
      // by its text, and so is a row of a list whose one drawn side is the divider under it.
      const sides = ['Top', 'Right', 'Bottom', 'Left'].filter((side) => (parseFloat(s[`border${ side }Width`]) || 0) > 0 && rgba(s[`border${ side }Color`])[3] > 0.05).length;
      const boxed = field || ownFill[3] > 0.05 || sides >= 2;
      let best = Math.max(rFill, rEdge);

      // A field drawn borderless inside a container that is the field's edge (a composer, a search bar).
      if (field && best < 3) {
        for (let e = el.parentElement, i = 0; e && i < 8; e = e.parentElement, i++) {
          const g = groundOf(e.parentElement || document.body).c;

          best = Math.max(best, edgeOf(e, g), ratio(over(rgba(getComputedStyle(e).backgroundColor), g), g));
        }
      }
      if (boxed && best < 3) {
        out.push({
          el: describe(el), label: (el.innerText || el.getAttribute('aria-label') || el.placeholder || '').trim().slice(0, 30), fill: +rFill.toFixed(2), edge: +rEdge.toFixed(2), bg: hex(ground),
        });
      }
    }

    return out;
  }

  function islands(root = document.body, dark = false) {
    const out = [];

    for (const el of root.querySelectorAll('*')) {
      const b = el.getBoundingClientRect();

      // A dialog's veil dims the page on purpose; images and video are content, not surfaces.
      if (b.width * b.height < 6000 || !opacityOf(el) || el.matches('.dev-modal') || el.closest('img, video, picture, canvas, .ui-media, #dev-channel-pill')) {
        continue;
      }
      const c = rgba(getComputedStyle(el).backgroundColor);

      if (c[3] < 0.5) {
        continue;
      }
      const L = lum(c);

      if ((!dark && L < 0.08) || (dark && L > 0.6)) {
        out.push({ el: describe(el), bg: hex(c), area: `${ Math.round(b.width) }x${ Math.round(b.height) }` });
      }
    }

    return out;
  }

  /** The view's scroller: the visible element with the most to scroll. */
  function scroller(root = document) {
    let best = null;
    let most = 40;

    for (const el of root.querySelectorAll('*')) {
      const s = getComputedStyle(el);

      if (!/(auto|scroll)/.test(s.overflowY) || !opacityOf(el)) {
        continue;
      }
      const more = el.scrollHeight - el.clientHeight;

      if (more > most && el.clientHeight > 200) {
        most = more;
        best = el;
      }
    }

    return best;
  }

  /** Text, controls and islands over the whole of the view: its scroller swept from top to bottom. */
  /*
   * Every finite animation run to its end: a tab the audit opens in the shared browser may get no frames,
   * which leaves a dialog's fade-in at its first keyframe, opacity 0. A pulse (infinite) is left running,
   * and its keyframes hold no opacity (tests/theme-tokens.test.mjs).
   */
  function settle() {
    for (const anim of document.getAnimations()) {
      try {
        if (anim.effect?.getComputedTiming?.().endTime !== Infinity) {
          anim.finish();
        }
      } catch {
        // An animation that cannot finish (infinite) is not in the way.
      }
    }
  }

  async function sweep({ dark = false, steps = 30, root: given = null } = {}) {
    settle();
    // With a dialog open, the dialog is the view: the page under its veil is another surface's audit.
    const dialogs = [...document.querySelectorAll('.dev-modal')].filter((m) => opacityOf(m));
    const root = given || dialogs[dialogs.length - 1] || document.body;
    const res = { checked: 0, text: [], controls: [], islands: [] };
    const take = () => {
      const t = text(root);

      res.checked += t.checked;
      res.text.push(...t.fails);
      res.controls.push(...controls(root));
      res.islands.push(...islands(root, dark));
    };
    const sc = scroller(root);

    if (!sc) {
      take();
    } else {
      sc.scrollTop = 0;
      await new Promise((r) => setTimeout(r, 300));
      for (let i = 0; i < steps; i++) {
        take();
        if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2) {
          break;
        }
        sc.scrollTop += sc.clientHeight * 0.85;
        await new Promise((r) => setTimeout(r, 300));
      }
      sc.scrollTop = 0;
    }

    return {
      checked:  res.checked,
      text:     group(res.text, (f) => `${ f.el }|${ f.fg }|${ f.bg }`).sort((a, b) => a.r - b.r),
      controls: group(res.controls, (f) => `${ f.el }|${ f.bg }|${ f.edge }`),
      islands:  group(res.islands, (f) => `${ f.el }|${ f.bg }`),
    };
  }

  const store = () => {
    for (const el of document.querySelectorAll('#__nuxt, #app, [data-v-app]')) {
      const s = el.__vue_app__?.config?.globalProperties?.$store;

      if (s) {
        return s;
      }
    }

    return window.$globalApp?.$store || null;
  };

  /** This tab's theme, in its memory only: `prefs/load` writes no cookie and nothing to the account. */
  async function setTheme(theme) {
    let s = store();

    for (let i = 0; i < 40 && !s; i++) {
      await new Promise((r) => setTimeout(r, 250));
      s = store();
    }
    s.commit('prefs/load', { key: 'theme', value: theme });
    await new Promise((r) => setTimeout(r, 600));

    return { theme: s.getters['prefs/theme'], body: document.body.className };
  }

  /** The focused element's ring: its outline (or box-shadow ring) against the ground around it, 3:1 or better. */
  function focusRing() {
    const el = document.activeElement;

    if (!el || el === document.body || exempt(el)) {
      return null;
    }
    // The ring is the control's own outline or box-shadow, or its field's (`:focus-within`) a step or two up.
    const ringOf = (e) => {
      const s = getComputedStyle(e);

      if ((parseFloat(s.outlineWidth) || 0) > 0 && s.outlineStyle !== 'none') {
        return rgba(s.outlineColor);
      }
      const m = /(rgba?\([^)]*\)|#[0-9a-f]{3,8})/i.exec(s.boxShadow || '');

      return m ? rgba(m[1]) : null;
    };
    let color = null;
    let at = el;

    for (let i = 0; at && i < 3; i++, at = at.parentElement) {
      color = ringOf(at);
      if (color) {
        break;
      }
    }
    // A list of tabs takes focus as a whole and rings its active tab (Rancher's Tabbed).
    if (!color) {
      const active = el.querySelector('.active, [aria-selected="true"]');

      color = active ? ringOf(active) : null;
      at = color ? active : at;
    }
    const ground = groundOf((at && at.parentElement) || document.body).c;
    const r = color ? ratio(over(color, ground), ground) : 0;

    return { el: describe(el), label: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 30), r: +r.toFixed(2), ring: color ? hex(over(color, ground)) : 'none', bg: hex(ground) };
  }

  window.__themeAudit = {
    text, controls, islands, sweep, scroller, setTheme, focusRing, settle, ratio, rgba, hex, groundOf,
  };

  return true;
}

/** How each surface is reached from its route, in the page: a function body returning when it is drawn. */
const SURFACES = {
  'my-work':       { path: 'my-work' },
  workspaces:      { path: 'workspaces' },
  focus:           { path: 'focus' },
  settings:        { path: 'settings' },
  setup:           { path: 'setup' },
  tools:           { path: 'tools' },
  skills:          { path: 'skills' },
  strata:          { path: 'strata' },
  automations:     { path: 'automations' },
  workspace:       { path: 'workspaces/:ws' },
  'pr-conversation': { path: 'workspaces/:ws', open: 'pr', tab: 'conversation' },
  'pr-files':      { path: 'workspaces/:ws', open: 'pr', tab: 'files' },
  'pr-checks':     { path: 'workspaces/:ws', open: 'pr', tab: 'checks' },
  'the-change':    { path: 'workspaces/:ws', open: 'change' },
  menu:            { path: 'workspaces/:ws', open: 'menu' },
  'hover-card':    { path: 'workspaces', open: 'hover' },
  drawer:          { path: 'my-work', open: 'drawer' },
};

/** Page script that opens a surface; it answers what it found. Nothing it presses starts or posts anything. */
function openSurface(kind, tab) {
  const sleepIn = (ms) => new Promise((r) => setTimeout(r, ms));
  const byText = (re, root = document) => [...root.querySelectorAll('button, a, [role=button], [role=tab]')].find((b) => re.test((b.innerText || '').trim()));

  return (async() => {
    if (kind === 'pr') {
      byText(/^Pull request/)?.click();
      for (let i = 0; i < 40 && !document.querySelector('[data-testid="pr-view"] [role=tablist]'); i++) {
        await sleepIn(500);
      }
      await sleepIn(1500);
      document.querySelector(`[data-testid="pr-view"] [data-testid="tab-${ tab }"]`)?.click();
      await sleepIn(2500);

      return !!document.querySelector('[data-testid="pr-view"]');
    }
    if (kind === 'change') {
      byText(/^The change/)?.click();
      await sleepIn(5000);

      return !!document.querySelector('.dev-modal');
    }
    if (kind === 'menu') {
      // A split button's menu: its caret only, which opens a list and does nothing else.
      const caret = document.querySelector('button[aria-haspopup="menu"]');

      caret?.click();
      await sleepIn(800);

      return !!caret && !!document.querySelector('[role=menu]');
    }
    if (kind === 'hover') {
      const row = document.querySelector('.dev-root a[href*="/workspaces/"], .dev-root [data-testid*="workspace"]');

      for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter']) {
        row?.dispatchEvent(new MouseEvent(type, { bubbles: true }));
      }
      await sleepIn(1500);

      return !!document.querySelector('.dev-popover');
    }
    if (kind === 'drawer') {
      window.dispatchEvent(new KeyboardEvent('keydown', {
        key: '`', code: 'Backquote', ctrlKey: true, shiftKey: true, bubbles: true,
      }));
      // The drawer is drawn into a host of its own (`.dev-overlay`, overlay.ts).
      const open = () => [...document.querySelectorAll('.dev-overlay .ui-dock-panel')].some((el) => el.getBoundingClientRect().height > 80);

      for (let i = 0; i < 30 && !open(); i++) {
        await sleepIn(500);
      }
      await sleepIn(3000);
      // Whatever the drawer focused stays unpressed: the audit reads, it never types.
      document.activeElement?.blur?.();

      return open();
    }

    return true;
  })();
}

/**
 * In the page: every open surface's ground against the theme's own tokens. A surface whose background is
 * transparent is judged by the ground it composites to.
 */
function surfaceGrounds() {
  const a = window.__themeAudit;

  a.settle();
  const body = getComputedStyle(document.body);
  const token = (n) => a.hex(a.rgba(body.getPropertyValue(n).trim()));
  // The theme's own grounds: the page, a card, a sunk well (Box tone `sunk`), and the terminal's.
  const want = {
    body: token('--body-bg'), box: token('--box-bg'), sunk: token('--sortable-table-header-bg'), terminal: token('--dev-terminal-bg'),
  };
  const at = (sel, pick = (els) => els[0]) => {
    const el = pick([...document.querySelectorAll(sel)].filter((e) => e.getBoundingClientRect().width > 0));

    return el ? a.hex(a.groundOf(el).c) : null;
  };
  const got = {
    'pr modal':   at('[data-testid="pr-view"]'),
    menu:         at('[role=menu]'),
    'hover card': at('.dev-popover:not(:has([role=menu]))'),
    drawer:       at('.dev-overlay .ui-dock-panel'),
    discussion:   at('[data-testid="pr-view"] [data-discussion]'),
    terminal:     (() => {
      const v = document.querySelector('.dev-overlay .xterm .xterm-viewport, .xterm .xterm-viewport');

      return v ? a.hex(a.rgba(getComputedStyle(v).backgroundColor)) : null;
    })(),
  };
  const ok = Object.fromEntries(Object.entries(got).filter(([, v]) => v).map(([k, v]) => [k, k === 'terminal' ? v === want.terminal : [want.body, want.box, want.sunk].includes(v) || null]));

  return { theme: document.body.className.match(/theme-(light|dark)/)?.[1], want, got, ok };
}

/**
 * A switch while things are open (AC 2, 3, 4): the pull request view with a discussion, a menu, the drawer
 * and its terminal. Then Rancher's theme flipped in this tab, by the pref and, under `auto`, by the
 * system's scheme (CDP's emulated media), with every surface's ground read one second later.
 */
async function liveSwitch(page, opts, base) {
  const out = [];

  await page.goto(`${ base }/dashboard/dev/c/_/workspaces/${ opts.workspace }?dev-channel=${ opts.channel }`, { waitMs: 2500 });
  await page.waitFor('.dev-root', { timeoutMs: 40_000 }).catch(() => {});
  await sleep(3000);
  await page.eval(`(${ installAudit.toString() })()`);
  await page.eval(`window.__themeAudit.setTheme('dark')`);
  const opened = {
    pr: await page.eval(`(${ openSurface.toString() })('pr', 'conversation')`),
    // A discussion it had before, opened again: its conversation is read, not started.
    discussion: await page.eval(`(async () => {
      const row = [...document.querySelectorAll('[data-testid="pr-view"] nav button')].find((b) => /reopen|open$/.test(b.innerText.trim()));
      row?.click();
      await new Promise((r) => setTimeout(r, 4000));
      return !!document.querySelector('[data-testid="pr-view"] [data-discussion]');
    })()`),
    'hover card': await page.eval(`(${ openSurface.toString() })('hover', '')`),
    drawer: await page.eval(`(${ openSurface.toString() })('drawer', '')`),
    menu: await page.eval(`(async () => {
      const caret = document.querySelector('[data-testid="pr-view"] button[aria-haspopup="menu"], button[aria-haspopup="menu"]');
      caret?.click();
      await new Promise((r) => setTimeout(r, 800));
      return !!document.querySelector('[role=menu]');
    })()`),
  };

  out.push({ step: 'opened', opened });
  const flip = async(how, theme) => {
    if (how === 'pref') {
      await page.eval(`(() => { const s = [...document.querySelectorAll('#__nuxt, #app, [data-v-app]')].map((el) => el.__vue_app__?.config?.globalProperties?.$store).find(Boolean); s.commit('prefs/load', { key: 'theme', value: ${ JSON.stringify(theme) } }); return true; })()`);
    } else {
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    }
    await sleep(1000);
    const seen = await page.eval(`(${ surfaceGrounds.toString() })()`);

    out.push({ step: `${ how } -> ${ theme }`, ...seen });
  };

  await flip('pref', 'light');
  await flip('pref', 'dark');
  await flip('pref', 'light');
  // `auto`: the pref says follow the system, and the system's scheme decides.
  await page.eval(`(() => { const s = [...document.querySelectorAll('#__nuxt, #app, [data-v-app]')].map((el) => el.__vue_app__?.config?.globalProperties?.$store).find(Boolean); s.commit('prefs/load', { key: 'theme', value: 'auto' }); return true; })()`);
  await flip('system', 'dark');
  await flip('system', 'light');
  await flip('system', 'dark');
  await page.send('Emulation.setEmulatedMedia', { features: [] });

  return out;
}

function loadRancherEnv() {
  const out = {};
  const file = path.join(os.homedir(), '.rancher', 'env');

  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = /^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/.exec(line);

      if (m) {
        out[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
      }
    }
  }

  return out;
}

function parseArgs(argv) {
  const env = loadRancherEnv();
  const opts = {
    url:       process.env.RANCHER_URL || env.RANCHER_URL || '',
    token:     process.env.RANCHER_TOKEN || env.RANCHER_TOKEN || '',
    themes:    ['light', 'dark'],
    surfaces:  Object.keys(SURFACES),
    workspace: process.env.E2E_WORKSPACE || '',
    mobile:    false,
    channel:   'live',
    hold:      false,
    focus:     0,
    switch:    false,
    out:       path.join(here, 'artifacts', 'theme-contrast'),
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];

    if (a === '--themes' || a === '--theme') {
      opts.themes = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    } else if (a === '--surfaces' || a === '--surface' || a === '--routes') {
      opts.surfaces = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    } else if (a === '--workspace') {
      opts.workspace = argv[++i];
    } else if (a === '--mobile') {
      opts.mobile = true;
    } else if (a === '--channel') {
      opts.channel = argv[++i];
    } else if (a === '--hold') {
      opts.hold = true;
    } else if (a === '--switch') {
      opts.switch = true;
    } else if (a === '--focus') {
      opts.focus = Number(argv[++i]) || 40;
    } else if (a === '--out') {
      opts.out = path.resolve(argv[++i]);
    } else if (a === '--url') {
      opts.url = argv[++i];
    } else if (a === '--print-audit') {
      console.log(`(${ installAudit.toString() })();\n// then: await __themeAudit.sweep({ dark: document.body.classList.contains('theme-dark') })`);
      process.exit(0);
    } else if (a === '--help' || a === '-h') {
      console.log('Usage: node e2e/theme-contrast.mjs [--themes light,dark] [--surfaces a,b] [--workspace name] [--mobile] [--channel live|stable] [--hold] [--out DIR] [--print-audit]');
      process.exit(0);
    }
  }

  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (!opts.url || !opts.token) {
    throw new Error('No Rancher URL or token (set RANCHER_URL and RANCHER_TOKEN, or open the panel to write ~/.rancher/env)');
  }
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  fs.mkdirSync(opts.out, { recursive: true });
  const base = opts.url.replace(/\/+$/, '');
  const api = (p, init = {}) => fetch(`${ base }${ p }`, { ...init, headers: { authorization: `Bearer ${ opts.token }`, 'content-type': 'application/json' } });
  const harness = process.env.CLAUDE_HARNESS_API || 'http://dev-api.dev-system.svc.cluster.local:8080';

  // A session of its own, deleted at the end: the person's own token as a page's cookie is one a page can log out.
  const minted = await api('/v3/token', { method: 'POST', body: JSON.stringify({ type: 'token', description: 'temporary: theme contrast audit', ttl: 3_600_000 }) }).then((r) => r.json());

  if (!minted?.token) {
    throw new Error(`Could not mint a temporary token: ${ JSON.stringify(minted).slice(0, 200) }`);
  }
  // dev-api takes a hold only from lte-live's own pod: run there (its `bin/dev-shell`) for `--hold` to count.
  if (opts.hold && opts.channel === 'live') {
    const held = await fetch(`${ harness }/live/hold/15`, { method: 'POST' }).then((r) => r.json()).catch((e) => ({ error: String(e) }));

    if (held?.error) {
      console.log(`[theme-contrast] the build is not held: ${ held.error }`);
    }
  }
  const vp = opts.mobile ? { width: 390, height: 844, isMobile: true } : { width: 1440, height: 900, isMobile: false };
  const { page, close } = await openCdpBrowser(vp);
  // A tab of the shared browser's that is not in front has no focus of its own, and `:focus` styles do not
  // apply in it: the focus rings measured would be none. Emulated, the page behaves as the one in front.
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  // Nothing this audit's tab saves reaches the person's preferences (lib/hold-prefs.mjs).
  const heldWrites = await holdPreferenceWrites(page);
  const results = [];
  const rawEval = page.eval.bind(page);

  // A live tab reloads when its build changes, and an evaluation in flight then never answers.
  page.eval = (x, ms = 120_000) => Promise.race([rawEval(x), sleep(ms).then(() => {
    throw new Error(`timed out after ${ ms }ms (did the page reload?)`);
  })]);

  try {
    await page.setCookie({ name: 'R_SESS', value: minted.token, url: base });
    if (opts.switch) {
      if (!opts.workspace) {
        throw new Error('--switch needs --workspace');
      }
      const steps = await liveSwitch(page, opts, base);
      const expected = { 'pref -> light': 'light', 'pref -> dark': 'dark', 'system -> light': 'light', 'system -> dark': 'dark' };

      for (const st of steps) {
        if (st.step === 'opened') {
          console.log(`opened: ${ JSON.stringify(st.opened) }`);
          continue;
        }
        const wrong = Object.entries(st.ok).filter(([, v]) => v !== true).map(([k]) => `${ k } ${ st.got[k] }`);
        const themeOk = st.theme === expected[st.step];
        const failures = wrong.length + (themeOk ? 0 : 1);

        console.log(`${ failures ? 'FAIL' : 'PASS' } switch ${ st.step }: body ${ st.theme }; ${ Object.entries(st.got).map(([k, v]) => `${ k } ${ v ?? 'not open' }`).join(', ') }${ wrong.length ? `; not the theme's ground: ${ wrong.join(', ') } (want ${ JSON.stringify(st.want) })` : '' }`);
        results.push({ surface: `switch ${ st.step }`, theme: st.theme, failures, ...st });
      }
    }
    for (const name of opts.switch ? [] : opts.surfaces) {
      const surface = SURFACES[name];

      if (!surface) {
        console.log(`SKIP ${ name }: no such surface (${ Object.keys(SURFACES).join(', ') })`);
        continue;
      }
      if (surface.path.includes(':ws') && !opts.workspace) {
        console.log(`SKIP ${ name }: needs --workspace`);
        continue;
      }
      for (const theme of opts.themes) {
        const target = `${ base }/dashboard/dev/c/_/${ surface.path.replace(':ws', opts.workspace) }?dev-channel=${ opts.channel }`;
        let res;

        // A live tab reloads when a newer build is served: a surface caught by one is measured again, once.
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            // Each surface from a clean tab: a dialog the last one opened is kept for this tab (page-memory's
            // session store) and would come back over the next page. The channel choice is kept.
            await page.eval(`(() => { try { for (const k of Object.keys(sessionStorage)) { if (k !== 'dev.channel') sessionStorage.removeItem(k); } } catch {} return true; })()`).catch(() => {});
            await page.goto(target, { waitMs: 2500 });
            await page.waitFor('.dev-root', { timeoutMs: 40_000 }).catch(() => {});
            await sleep(3000);
            await page.eval(`(${ installAudit.toString() })()`);
            const applied = await page.eval(`window.__themeAudit.setTheme(${ JSON.stringify(theme) })`);
            const opened = surface.open ? await page.eval(`(${ openSurface.toString() })(${ JSON.stringify(surface.open) }, ${ JSON.stringify(surface.tab || '') })`) : true;

            res = await page.eval(`window.__themeAudit.sweep({ dark: ${ theme === 'dark' } })`);
            // A reload under the measure brings the account's theme back: what was measured was not this theme.
            if (!(await page.eval('document.body.className')).includes(`theme-${ theme }`)) {
              throw new Error('the page reloaded during the measure');
            }
            res.applied = applied;
            res.opened = opened;
            await page.eval('window.__themeAudit.settle()');
            // Focus rings, by real Tab presses (a synthetic event moves no focus): every ring 3:1 on its ground.
            if (opts.focus && !surface.open) {
              const rings = [];

              for (let i = 0; i < opts.focus; i++) {
                for (const type of ['rawKeyDown', 'keyUp']) {
                  await page.send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
                }
                await sleep(120);
                const ring = await page.eval('window.__themeAudit.focusRing()');

                if (ring && ring.r < 3) {
                  rings.push(ring);
                }
              }
              res.focus = [...new Map(rings.map((f) => [`${ f.el }|${ f.ring }|${ f.bg }`, f])).values()];
            }
            await page.screenshot(path.join(opts.out, `${ name }-${ theme }${ opts.mobile ? '-phone' : '' }.png`));
          } catch (e) {
            res = {
              error: String(e?.message || e), text: [], controls: [], islands: [],
            };
          }
          if (!/navigated|closed|timed out|settle|reloaded/.test(res.error || '')) {
            break;
          }
          await sleep(15_000);
        }
        const failures = (res.text?.length || 0) + (res.controls?.length || 0) + (res.islands?.length || 0) + (res.focus?.length || 0) + (res.error ? 1 : 0) + (res.opened === false ? 1 : 0);

        console.log(`${ failures ? 'FAIL' : 'PASS' } ${ name } [${ theme }${ opts.mobile ? '/phone' : '' }] ${ res.checked || 0 } text runs`
          + `${ res.text?.length ? `; text ${ res.text.map((f) => `${ f.el } "${ f.text }" ${ f.r }:1 ${ f.fg }/${ f.bg } x${ f.count }`).slice(0, 6).join(' | ') }` : '' }`
          + `${ res.controls?.length ? `; controls ${ res.controls.map((f) => `${ f.el } "${ f.label }" fill ${ f.fill } edge ${ f.edge } x${ f.count }`).slice(0, 6).join(' | ') }` : '' }`
          + `${ res.islands?.length ? `; islands ${ res.islands.map((f) => `${ f.el } ${ f.bg } ${ f.area }`).slice(0, 4).join(' | ') }` : '' }`
          + `${ res.focus?.length ? `; focus rings ${ res.focus.map((f) => `${ f.el } "${ f.label }" ${ f.r }:1 ${ f.ring }/${ f.bg }`).slice(0, 4).join(' | ') }` : '' }`
          + `${ res.opened === false ? '; the surface did not open' : '' }${ res.error ? `; ${ res.error }` : '' }`);
        results.push({
          surface: name, theme, phone: opts.mobile, failures, ...res,
        });
      }
    }
  } finally {
    // A tab that navigated away under the audit can leave the close unanswered: the token and the hold
    // are let go regardless.
    await Promise.race([close().catch(() => {}), sleep(10_000)]);
    if (minted.id) {
      await api(`/v3/tokens/${ minted.id }`, { method: 'DELETE' }).catch(() => {});
    }
    if (opts.hold && opts.channel === 'live') {
      await fetch(`${ harness }/live/hold/0`, { method: 'POST' }).catch(() => {});
    }
  }

  const report = path.join(opts.out, `report${ opts.mobile ? '-phone' : '' }.json`);

  fs.writeFileSync(report, JSON.stringify({
    generated: new Date().toISOString(), target: base, channel: opts.channel, preferenceWritesHeld: heldWrites.length, results,
  }, null, 1));
  console.log(`[theme-contrast] ${ heldWrites.length } preference writes held in the tab, none sent`);
  const failed = results.filter((r) => r.failures).length;

  console.log(`\n[theme-contrast] ${ results.length - failed }/${ results.length } passed -> ${ report }`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('[theme-contrast] fatal:', e?.message || e);
  process.exit(1);
});
