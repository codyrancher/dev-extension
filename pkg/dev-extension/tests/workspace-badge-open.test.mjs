// My Work's workspace badge opens its workspace (the person, 2026-12-04): the badge under a card's button is a button
// now, UiBadge's `as="button"`, and a press opens that workspace in the modal Open it uses (NextUpWidget's
// openWorkspace: the embedded workspace, or its page where embedding is off), with focus back on the badge after. It
// does what Open it does (the person, 2026-12-04): the face's landing and an agent report's read mark. UiBadge is
// compiled and mounted in a DOM here, so what is checked is what the browser gets.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileTemplate } from '@vue/compiler-sfc';
import { workspaceLinkOf } from '../next-up.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');

// Vue's DOM runtime looks for a document when it loads, so the DOM comes first.
const dom = new JSDOM('<!doctype html><html><body></body></html>');

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Element = dom.window.Element;
globalThis.SVGElement = dom.window.SVGElement;

const Vue = await import('vue');

/** UiBadge.vue as the page builds it: its script, with the tones it validates against, and its compiled template. */
function badgeComponent() {
  const { descriptor } = parse(read('ui/base/UiBadge.vue'), { filename: 'UiBadge.vue' });
  const tones = /export const TONES = (\[[^\]]*\])/.exec(read('ui/tokens/index.ts'))[1].replace(/'/g, '"');
  const script = descriptor.script.content
    .replace(/^import \{ TONES \} from '\.\.\/tokens';$/m, `const TONES = ${ tones };`)
    .replace('export default', 'return');
  const component = new Function(script)();
  const { code, errors } = compileTemplate({
    source: descriptor.template.content, filename: 'UiBadge.vue', id: 'ui-badge', compilerOptions: { mode: 'function' },
  });

  assert.deepEqual(errors, [], 'UiBadge.vue compiles');
  component.render = new Function('Vue', code)(Vue);

  return component;
}

const Badge = badgeComponent();

function mount(props, words) {
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render: () => Vue.h(Badge, props, { default: () => words }) });

  // The tooltip's text, where the directive was put.
  app.directive('clean-tooltip', { mounted: (el, binding) => el.setAttribute('data-tip', binding.value ?? '') });
  app.mount(host);

  return { host, unmount: () => app.unmount() };
}

test('UiBadge as="button" is a button around the same pill, with the caller\'s name, test id and press on the button', () => {
  const pressed = [];
  const { host, unmount } = mount({
    as: 'button', tone: 'accent', size: 'xs', 'aria-label': 'Open the workspace issue-19337', 'data-testid': 'next-up-workspace-open', onClick: () => pressed.push('press'),
  }, 'issue-19337');
  const button = host.firstElementChild;

  assert.equal(button.tagName, 'BUTTON');
  assert.equal(button.getAttribute('type'), 'button', 'never a submit inside a form');
  assert.equal(button.className, 'ui-badge-button');
  assert.equal(button.getAttribute('aria-label'), 'Open the workspace issue-19337');
  assert.equal(button.getAttribute('data-testid'), 'next-up-workspace-open');

  const pills = button.querySelectorAll('.ui-badge');

  assert.equal(pills.length, 1, 'one pill inside');
  assert.equal(pills[0].tagName, 'SPAN');
  assert.deepEqual([...pills[0].classList].sort(), ['ui-badge', 'ui-badge--size-xs', 'ui-badge--tone-accent']);
  assert.equal(pills[0].textContent.trim(), 'issue-19337');
  assert.equal(pills[0].getAttribute('aria-label'), null, 'the name is said once, on the button');
  assert.equal(pills[0].getAttribute('data-testid'), null);

  button.click();
  assert.deepEqual(pressed, ['press']);
  unmount();
});

test('UiBadge as="button" puts its title on the button, so it shows over the whole target, and not on the pill too', () => {
  const { host, unmount } = mount({ as: 'button', title: 'Open lte-pr-1216' }, 'pr-1216');
  const button = host.firstElementChild;

  assert.equal(button.getAttribute('data-tip'), 'Open lte-pr-1216');
  assert.equal(button.querySelector('.ui-badge').getAttribute('data-tip'), '', 'one tooltip');
  unmount();
  const plain = mount({ title: 'A pill' }, 'x');

  assert.equal(plain.host.firstElementChild.getAttribute('data-tip'), 'A pill', 'a span badge keeps its own');
  plain.unmount();
});

test('UiBadge is a span as before when nothing asks for a button', () => {
  const { host, unmount } = mount({ tone: 'accent', size: 'xs', 'data-testid': 'a-badge' }, 'issue-1');
  const root = host.firstElementChild;

  assert.equal(root.tagName, 'SPAN');
  assert.deepEqual([...root.classList].sort(), ['ui-badge', 'ui-badge--size-xs', 'ui-badge--tone-accent']);
  assert.equal(root.getAttribute('data-testid'), 'a-badge');
  assert.equal(host.querySelector('button'), null);
  unmount();
});

test('UiBadge as="button" keeps the pill\'s other looks (a scoped label) inside the button', () => {
  const { host, unmount } = mount({ as: 'button', scope: 'kind', color: '#d73a4a' }, 'bug');
  const pill = host.querySelector('button > .ui-badge');

  assert.ok(pill.classList.contains('ui-badge--colored'));
  assert.ok(pill.classList.contains('ui-badge--scoped'));
  assert.equal(pill.querySelector('.ui-badge__scope').textContent, 'kind');
  assert.equal(pill.querySelector('.ui-badge__value').textContent.trim(), 'bug');
  unmount();
});

test('UiBadge as="button" is a 24 tall target, an edge on hover where there is a pointer, the focus ring on the pill', () => {
  const style = parse(read('ui/base/UiBadge.vue'), { filename: 'UiBadge.vue' }).descriptor.styles[0].content;
  const rules = style.slice(style.indexOf('.ui-badge-button {'));

  assert.match(rules, /^\.ui-badge-button \{\n\s+display:\s+inline-flex;\n\s+align-items:\s+center;\n\s+min-height:\s+24px;/);
  assert.match(rules, /border:\s+0;\n\s+background:\s+transparent;/);
  assert.match(rules, /cursor:\s+pointer;/);
  // The pill takes no pointer events, so its own (empty) tooltip never replaces the button's title.
  assert.match(rules, /\n {2}\.ui-badge \{\n\s+pointer-events: none;/);
  assert.match(rules, /@media \(hover: hover\) \{\n\s+&:hover \.ui-badge \{ box-shadow: inset 0 0 0 1px currentColor; \}/);
  assert.match(rules, /&:focus-visible \.ui-badge \{\n\s+outline:\s+var\(--dev-focus-ring\);\n\s+outline-offset: var\(--dev-focus-offset\);/);
  assert.doesNotMatch(rules, /max-width/, 'a phone\'s 44 is UiDecisionStack\'s, which keeps the row 24');
});

test('on a phone, the badge under a card\'s button is a 44 target in a row no taller than "No workspace yet"', () => {
  const style = parse(read('ui/base/UiDecisionStack.vue'), { filename: 'UiDecisionStack.vue' }).descriptor.styles[0].content;
  const phone = style.slice(style.indexOf('@mixin phone {'), style.indexOf('@container ui-item-card ('));
  const space2 = Number(/--dev-space-2: (\d+)px;/.exec(read('design/tokens.css'))[1]);
  const px = (value) => (value === 'var(--dev-space-2)' ? space2 : (value === 'calc(-1 * var(--dev-space-2))' ? -space2 : Number(/^(-?\d+)px$/.exec(value)[1])));
  const touch = /\.ui-decision-stack__link:has\(a, button\) \{([\s\S]*?)\n {2}\}/.exec(phone)[1];
  const target = /:deep\(a\),\n\s+:deep\(button\) \{([^}]*)\}/.exec(touch)[1];
  const prop = (name) => px(new RegExp(`${ name }:\\s+([^;]+);`).exec(target)[1]);

  // The row is the one words have, 24 (the base rule), with nothing on a phone to make it taller.
  assert.match(style, /\.ui-decision-stack__link \{[^}]*min-height:\s+24px;/);
  assert.doesNotMatch(touch.replace(target, ''), /min-height/, 'the row and its children keep 24');
  // Its width its own, centered by the row as "No workspace yet" is: a stretched caption row kept the badge on the left.
  assert.doesNotMatch(touch, /flex:/);
  assert.match(phone, /\.ui-decision-stack__link \{\n\s+--ui-button-flush-h: 44px;\n\n\s+justify-content: center;/);
  // The target: 44, of which the paddings take as much as the margins give back, so 24 is laid out.
  assert.equal(prop('min-height'), 44);
  assert.equal(prop('padding-top'), -prop('margin-top'));
  assert.equal(prop('padding-bottom'), -prop('margin-bottom'));
  assert.equal(prop('min-height') - prop('padding-top') - prop('padding-bottom'), 24, 'laid out as 24');
  assert.match(target, /box-sizing:\s+border-box;/);
  // It reaches no further up than the stack's gap, so the button above keeps every pixel of its own.
  assert.match(phone, /\.ui-decision-stack \{[^}]*gap:\s+var\(--dev-space-2\);/);
  assert.equal(prop('padding-top'), space2);
});

test('the catalog documents UiBadge\'s `as`', () => {
  const entry = JSON.parse(read('ui/catalog.json')).base.UiBadge;

  assert.ok(entry.props.includes('as'));
  assert.match(entry.purpose, /`as="button"` the same pill as a button/);
  assert.match(entry.purpose, /its `title` on the button/);
});

test('a card\'s workspace badge is a button that opens its workspace, and "No workspace yet" stays words', () => {
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const start = widget.indexOf('data-testid="next-up-workspace"');
  const caption = widget.slice(start, widget.indexOf('No workspace yet', start));

  // While Open workspace makes one, the line says so instead (open-workspace-brief review round 1), then the badge.
  assert.match(caption, /<template v-if="makingOf\(item\)">[\s\S]*?role="status"\n\s+aria-busy="true"\n\s+data-testid="next-up-workspace-making"\n\s+>\n\s+Making \{\{ makingOf\(item\) \}\}…/);
  assert.match(caption, /<UiBadge\n\s+v-else-if="workspaceCaptionOf\(item\)\.name"\n\s+as="button"\n\s+tone="accent"\n\s+size="xs"\n\s+:aria-label="`Open the workspace \$\{ workspaceCaptionOf\(item\)\.name \}`"\n\s+:title="`Open \$\{ workspaceCaptionOf\(item\)\.name \}`"\n\s+data-testid="next-up-workspace-open"\n\s+@click="openCardWorkspace\(item\)"\n\s+>/);
  // With none, the folder and the words, and nothing to press.
  assert.match(caption, /<template v-else>\n\s+<UiIcon\n\s+name="icon-folder"\n\s+size="xs"\n\s+tone="muted"\n\s+\/>\n\s+<UiText\n\s+size="xs"\n\s+tone="muted"\n\s+>\n\s+$/);
  assert.equal((caption.match(/@click/g) || []).length, 1, 'the badge is the caption\'s one control');
});

/** A method of NextUpWidget, as a function over a `this` of the test's own; `globals` are the module names it reads. */
function method(signature, globals = {}) {
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const start = widget.indexOf(`    ${ signature } {\n`);

  assert.ok(start > 0, `NextUpWidget has ${ signature }`);
  const body = widget.slice(start + signature.length + 7, widget.indexOf('\n    },\n', start));
  const params = /\(([^)]*)\)/.exec(signature)[1].split(',').map((p) => p.trim());
  // eslint-disable-next-line no-new-func
  const Fn = signature.startsWith('async ') ? Object.getPrototypeOf(async() => {}).constructor : Function;

  const fn = new Fn(...Object.keys(globals), ...params, 'window', body);

  return function(...args) {
    return fn.call(this, ...Object.values(globals), ...args);
  };
}

/** The widget's own openStarted, so a started card's road is the widget's and not the test's. */
const openStarted = method('openStarted(item, back = \'\')', { workspaceLinkOf });
/** The widget's own workspaceNameOf: the card's workspace, or the one Open workspace made for it this visit. */
const workspaceNameOf = method('workspaceNameOf(item)');

/**
 * What a press does, recorded: the read mark, and what is opened or started with which landing. `started` is the
 * widget's record of what was started from a card, by key.
 */
function pressed(fn, item, face, args = [], started = {}) {
  const calls = [];
  const self = {
    started,
    resolved:      {},
    primaryOf:     () => face,
    viewed:        (one) => calls.push(['viewed', one.key]),
    openWorkspace: (one, name, link, back) => calls.push(['workspace', one.key, name, link, back]),
    openPr:        () => calls.push(['pr']),
    openDrawer:    () => calls.push(['drawer']),
    begin:         () => calls.push(['start']),
    openStarted,
    workspaceNameOf,
    made:          {},
  };

  return Promise.resolve(fn.call(self, item, ...args, { open: () => calls.push(['tab']) })).then(() => calls);
}

test('the badge does what Open it does: the face\'s landing, and an agent report\'s read mark, with focus back on the badge', async() => {
  const badge = method('openCardWorkspace(item)');
  const openIt = method('async runPrimary(item, primary)');
  const item = { key: 'k1', workspace: 'lte-pr-1216', conversation: 'c1' };
  const findings = { open: 'review', tab: 'findings' };

  for (const face of [
    { rule: 'workspace', link: findings, views: true }, // an agent's report: read when opened
    { rule: 'workspace', link: findings },
    { rule: 'workspace', link: null },
  ]) {
    const viaBadge = await pressed(badge, item, face);
    const viaOpenIt = await pressed(openIt, item, face, [face]);

    assert.deepEqual(viaBadge.map((c) => c.slice(0, 4)), viaOpenIt.map((c) => c.slice(0, 4)), JSON.stringify(face));
    assert.equal(viaBadge.at(-1)[4], 'next-up-workspace-open', 'focus back on the badge');
  }
  assert.deepEqual(await pressed(badge, item, { rule: 'workspace', link: findings, views: true }), [['viewed', 'k1'], ['workspace', 'k1', 'lte-pr-1216', findings, 'next-up-workspace-open']]);
  // A face that starts something: the badge starts nothing, it opens the workspace where that face would land.
  assert.deepEqual(await pressed(badge, item, { rule: 'start', link: findings, starts: true }), [['workspace', 'k1', 'lte-pr-1216', findings, 'next-up-workspace-open']]);
});

test('on a card started here, the badge goes where Open it goes: the conversation that start began', async() => {
  const badge = method('openCardWorkspace(item)');
  const openIt = method('async runPrimary(item, primary)');
  const item = { key: 'k1', workspace: 'lte-pr-1216', task: 'review-findings' };
  // The started face (actionsOf), and what the start left: the workspace it ran in and the conversation it began.
  const face = { id: 'open-started', label: 'Open it', opens: true };
  const started = { k1: { workspace: 'lte-pr-1216-fix', conversation: 'c9' } };
  const conversation = { open: 'conversation', focus: 'c9' };
  const viaBadge = await pressed(badge, item, face, [], started);
  const viaOpenIt = await pressed(openIt, item, face, [face], started);

  assert.deepEqual(viaOpenIt, [['workspace', 'k1', 'lte-pr-1216-fix', conversation, '']]);
  assert.deepEqual(viaBadge, [['workspace', 'k1', 'lte-pr-1216-fix', conversation, 'next-up-workspace-open']], 'not the card\'s workspace at its findings');
  // Nothing on record (Open it opens nothing then): neither does the badge.
  assert.deepEqual(await pressed(badge, item, face, [], {}), []);
  assert.deepEqual(await pressed(openIt, item, face, [face], {}), []);
});

test('the badge says one name: the one it shows is its accessible name\'s and its title\'s', () => {
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const start = widget.indexOf('data-testid="next-up-workspace-open"');
  const open = widget.lastIndexOf('<UiBadge', start);
  const tag = widget.slice(open, widget.indexOf('</UiBadge>', start));

  assert.match(tag, /:aria-label="`Open the workspace \$\{ workspaceCaptionOf\(item\)\.name \}`"/);
  assert.match(tag, /:title="`Open \$\{ workspaceCaptionOf\(item\)\.name \}`"/);
  assert.match(tag, /\n\s+\{\{ workspaceCaptionOf\(item\)\.name \}\}\n/);
  assert.doesNotMatch(tag, /item\.workspace/);
});

test('the badge opens in the modal Open it uses, and focus comes back to the badge', () => {
  const widget = read('components/home/widgets/NextUpWidget.vue');

  // openWorkspace is the one way: the embedded workspace in WorkspaceModal, or its page where embedding is off.
  // On that workspace's own page it opens there, not over itself (assistant-cards review round 1, 16).
  assert.match(widget, /async openWorkspace\(item, name, link, back = ''\) \{\n\s+if \(!name\) \{\n\s+return;\n\s+\}\n[^\n]*\n\s+const here = [^\n]+\n\n\s+if \(here \|\| !await workspaceEmbeds\(\)\) \{\n\s+this\.\$router\.push\(workspaceRoute\(name, link\?\.open \? link : undefined\)\);/);
  assert.match(widget, /this\.modal = \{\n\s+item, name, link: link \|\| null, pr: null, title: this\.cardTitle\(item\), url: item\.url \|\| '', back,\n\s+\};/);
  // Closed: the badge again while its card is still there, else the next card's face, as before.
  assert.match(widget, /const back = this\.modal\?\.back \|\| '';\n\n\s+this\.modal = null;\n\s+this\.restore\(item, !!item && !this\.visible\.some\(\(one\) => one\.key === item\.key\), back\);/);
  assert.match(widget, /this\.focusAfter\(item, next, back\);/);
  assert.match(widget, /const button = \(!next && back && row\?\.querySelector\(`\[data-testid="\$\{ back \}"\]`\)\) \|\| row\?\.querySelector\('\[data-testid="next-up-primary"\]'\);/);
});
