// A conversation in a dialog or a sheet (UiModal `fill`): the chat fills the dialog, only its transcript scrolls,
// the tab strip, the status row and the composer stay in view, and on a phone the composer rides above the keyboard.
// The person, 2026-11-28: "the entire modal is scrollable where the chat should fill the height and the history is
// what should be scrollable."
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { visibleInsets } from '../viewport-insets.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('a transcript scroller is the containing block of what is absolutely placed in it', () => {
  const box = source('ui/layout/Box.vue');

  // A button's screen-reader-only text in a turn was placed against the conversation's root, outside the
  // transcript's clip, and the dialog body grew by the history's height and scrolled as one.
  assert.match(box, /'ui-box--gutter-stable': transcriptScroller,/);
  assert.match(box, /&--gutter-stable {4}\{ scrollbar-gutter: stable; position: relative; \}/);
  assert.match(box, /return this\.gutter === 'transcript' && \(this\.scroll === 'y' \|\| this\.scroll === 'both'\);/);
  // The scroller ChatPane draws is one: its history scrolls, and fills what is left.
  assert.match(source('components/ChatPane.vue'), /<Box\n\s+ref="log"\n\s+scroll="y"\n\s+fill\n[\s\S]{0,80}gutter="transcript"\n\s+inset-top/);
  // Later rules still win where a transcript box is placed some other way.
  assert.ok(box.indexOf('&--gutter-stable') < box.indexOf('&--pos-absolute'), 'position="absolute" still places it');
});

test('UiModal `fill`: the body is a clipped flex column, never a scroller, and an ordinary dialog still scrolls its body', () => {
  const modal = source('components/DevModal.vue');

  assert.match(modal, /fill: \{\n\s+type: {4}Boolean,\n\s+default: false,\n\s+\},/, 'off by default: every other dialog is as it was');
  assert.match(modal, /'dev-modal--fill': fill,/);
  // Every dialog's body: a flex column that scrolls what does not fit.
  assert.match(modal, /&__body \{\n\s+flex: {11}1 1 auto;\n\s+min-height: {5}0;\n\s+display: {8}flex;\n\s+flex-direction: column;\n\s+overflow: {7}auto;/);
  // A filling one clips instead: `clip`, so a focus or a landing inside cannot scroll it the way it can a hidden box.
  assert.match(modal, /&--fill &__body \{\n\s+overflow: hidden;\n\s+overflow: clip;\n\s+\}/);
  // Two classes, so the phone's one-class `overflow-x: hidden` cannot turn the clip back into a hidden scroller.
  assert.match(modal, /&__body \{ padding: (?:16px|var\(--dev-inset\)); overflow-x: hidden; min-width: 0; \}/);
});

test('UiModal `fill` on a phone keeps to the visible viewport, so the keyboard covers nothing of its foot', () => {
  const modal = source('components/DevModal.vue');
  const phone = modal.slice(modal.indexOf('@media (max-width: 760px)'));

  assert.match(modal, /import \{ visibleInsets \} from '\.\.\/viewport-insets\.mjs';/);
  assert.match(modal, /if \(this\.fill && window\.visualViewport\) \{\n\s+this\.onViewport = \(\) => this\.followViewport\(\);\n\s+window\.visualViewport\.addEventListener\('resize', this\.onViewport\);\n\s+window\.visualViewport\.addEventListener\('scroll', this\.onViewport\);/);
  assert.match(modal, /window\.visualViewport\?\.removeEventListener\('resize', this\.onViewport\);\n\s+window\.visualViewport\?\.removeEventListener\('scroll', this\.onViewport\);/, 'and stops listening when it closes');
  assert.match(modal, /const \{ top, bottom \} = visibleInsets\(window\.innerHeight, window\.visualViewport\);/);
  assert.match(modal, /'--dm-vv-top': `\$\{ this\.viewport\.top \}px`, '--dm-vv-bottom': `\$\{ this\.viewport\.bottom \}px`/);
  assert.match(modal, /:style="\[layerStyle, viewportStyle\]"/);
  // Only at a phone's width: a desktop's visual viewport moves with a trackpad's pinch, and no keyboard covers it.
  assert.match(phone, /&--fill \{\n\s+top: {4}var\(--dm-vv-top, 0px\);\n\s+bottom: var\(--dm-vv-bottom, 0px\);\n\s+height: auto;\n\s+\}/);
  assert.ok(phone.indexOf('&--fill {') > phone.indexOf('&--wsheet {'), 'after the decision sheets\' height, which it would otherwise lose to');
  assert.doesNotMatch(modal.slice(0, modal.indexOf('@media (max-width: 760px)')), /&--fill \{/);
});

test('visibleInsets: the keyboard is the bottom inset, a pan the top one, and a zoom neither', () => {
  assert.deepEqual(visibleInsets(844, { height: 844, offsetTop: 0, scale: 1 }), { top: 0, bottom: 0 }, 'no keyboard');
  assert.deepEqual(visibleInsets(844, { height: 508, offsetTop: 0, scale: 1 }), { top: 0, bottom: 336 }, 'a keyboard 336 tall');
  assert.deepEqual(visibleInsets(844, { height: 508, offsetTop: 120, scale: 1 }), { top: 120, bottom: 216 }, 'the page panned up to show the caret');
  assert.deepEqual(visibleInsets(844, { height: 507.6, offsetTop: 0.4, scale: 1 }), { top: 0, bottom: 336 }, 'whole px');
  assert.deepEqual(visibleInsets(844, { height: 422, offsetTop: 200, scale: 2 }), { top: 0, bottom: 0 }, 'a pinch zoom is not a keyboard');
  assert.deepEqual(visibleInsets(844, { height: 844, offsetTop: 0, scale: 0.9995 }), { top: 0, bottom: 0 }, 'zoomed back out');
  assert.deepEqual(visibleInsets(844, null), { top: 0, bottom: 0 }, 'no visual viewport');
  assert.deepEqual(visibleInsets(800, { height: 844, offsetTop: 0, scale: 1 }), { top: 0, bottom: 0 }, 'never negative');
  assert.deepEqual(visibleInsets(844, { offsetTop: 0, scale: 1 }), { top: 0, bottom: 0 }, 'a height it did not say');
});

test('every conversation that opens in a dialog or a sheet opens in a filling one: the conversation dialog', () => {
  // The one dialog every conversation opens in (ConversationModal) is a filling UiModal at its largest.
  assert.match(source('components/ConversationModal.vue'), /<UiModal\n\s+size="large"\n\s+fill\n\s+:padded="false"\n\s+head-controls\n/);
  const hosts = {
    'components/GlobalConversations.vue': /<ConversationModal\n\s+v-if="chatSession"/,
    'components/WorkspaceRail.vue':       /<ConversationModal\n\s+v-if="popped"/,
    'components/code/CodeDiscussion.vue': /<ConversationModal\n\s+v-if="narrow && sheet"/,
    'components/AgentPanel.vue':          /<ConversationModal\n\s+v-if="narrow && phoneChatSession"/,
    'components/WorkspacePr.vue':         /<ConversationModal\n\s+v-if="sheetNarrow && reviewSheet && reviewSession"/,
  };

  for (const [file, opening] of Object.entries(hosts)) {
    assert.match(source(file), opening, file);
  }
  assert.match(source('components/WorkspaceRail.vue'), /<ConversationModal\n\s+v-if="narrow && phoneChat"/, 'the phone\'s workspace conversation too');

  // And the sweep: any dialog in components/ or pages/ that holds a terminal or a chat directly is a filling one.
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        walk(rel);
      } else if (rel.endsWith('.vue')) {
        files.push(rel);
      }
    }
  };

  walk('components');
  walk('pages');
  const found = [];

  for (const file of files) {
    const text = source(file);
    const template = text.slice(text.indexOf('<template>'));
    const stack = [];

    for (const tag of template.matchAll(/<(\/?)(UiModal|DevModal)\b([^>]*)>/g)) {
      if (!tag[1]) {
        stack.push({ attrs: tag[3], start: tag.index + tag[0].length });
        continue;
      }
      const open = stack.pop();

      if (!open) {
        continue;
      }
      const body = template.slice(open.start, tag.index);
      // Only what is this dialog's own, not a dialog nested inside it.
      const own = body.replace(/<(UiModal|DevModal)\b[\s\S]*?<\/\1>/g, '');

      if (/<(StudioTerminal|PodTerminal|ChatPane)\b/.test(own)) {
        found.push(file);
      }
    }
  }
  assert.deepEqual([...new Set(found)], [], 'no dialog holds a conversation but ConversationModal');
});
