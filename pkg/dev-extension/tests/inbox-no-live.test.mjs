// The bell had an item while live had changes stable did not ("Live has changes stable doesn't, so a stable tab runs
// older code than live.", Open Workbench Live), and the Workbench menu button already pulses for the same fact. It is
// gone (the person, 2026-12-20: "With the pulse of the title I don't think we need this live notification under the
// bell"). The fact is not: liveDiffNow still drives the button's pulse, its name and the menu's Live row, and none of
// them reads the inbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { inboxItems } from '../inbox-items.mjs';
import { liveDiffers, switcherPulses } from '../live-differs.mjs';
import { workbenchMenuLabel } from '../whats-new.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');
const shell = read('pages/DevShell.vue');
const inbox = read('inbox.ts');

/** One of DevShell's computeds, with `names` given to it. */
function computedOf(head, names = {}) {
  const at = shell.indexOf(`\n    ${ head }`, shell.indexOf('  computed: {'));

  assert.ok(at >= 0, `DevShell has ${ head }`);

  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(names), `return function ${ shell.slice(at + 5, shell.indexOf('\n    },', at) + 6) }`)(...Object.values(names));
}

// The installed release's commit, and a live build serving a later one: live differs.
const release = { version: '0.3.900', sha: 'aaa' };
const diff = liveDiffers({ build: { serving: 5, sha: 'bbb', dirty: false }, release }, '0.3.900');

test('the inbox has no item for live having changes, for an administrator or anyone, in a stable tab or a live one', () => {
  assert.equal(diff.differs, true, 'the fixture is a live build with changes');
  for (const install of [{ admin: true }, { admin: false }]) {
    for (const live of [false, true]) {
      const items = inboxItems({
        install, agentOwn: true, adopted: false, live, liveDiff: diff, announcements: [], now: Date.parse('2026-12-20T12:00:00Z'),
      });

      assert.deepEqual(items.filter((i) => /live/i.test(`${ i.id } ${ i.title } ${ i.action?.id || '' } ${ i.action?.label || '' }`)), [], `admin ${ install.admin }, live tab ${ live }`);
    }
  }
  assert.doesNotMatch(inbox, /liveDiff:\s+liveDiffNow\(\)|live:\s+CHANNEL === 'live'|case 'open-live'/, 'the inbox is not given the fact, and has no button for it');
});

test('the title still pulses for it, says why in its name, and the menu\'s Live row still has it, none of them from the inbox', () => {
  const liveDiff = computedOf('liveDiff() {', { liveDiffNow: () => diff });

  assert.deepEqual(liveDiff.call({}), diff, 'DevShell\'s fact is liveDiffNow\'s');
  assert.match(inbox, /export function liveDiffNow\(\)[^\n]*\{\n\s+return src\.live \? liveDiffers\(src\.live, installedVersion\(\)\) : \{ differs: false, why: '', fp: '' \};\n\}/, 'read from /live, not from the items');

  const pulse = computedOf('pulse() {', { switcherPulses });
  const tab = {
    install: { admin: true }, switcherSeen: '', liveDiff: diff, liveTab: false, menu: false,
  };

  assert.equal(pulse.call(tab), true, 'an administrator\'s stable tab, not seen yet');
  assert.equal(pulse.call({ ...tab, switcherSeen: diff.fp }), false, 'seen');
  const brandPulse = computedOf('brandPulse() {');

  assert.equal(brandPulse.call({ pulse: true, whatsNewPulse: false, hooksRow: null }), true);
  const switcherLabel = computedOf('switcherLabel() {', { workbenchMenuLabel });

  assert.equal(switcherLabel.call({
    liveTab: false, pulse: true, liveDiff: diff, whatsNewPulse: false, hooksRow: null,
  }), `Workbench menu. New: ${ diff.why }`);
  assert.equal((shell.match(/<LiveMenu\n[^>]*?:live-diff="liveDiff"/g) || []).length, 2, 'the Live row, in the menu and a phone\'s drawer, is given the same fact');

  for (const head of ['liveDiff() {', 'pulse() {', 'brandPulse() {', 'switcherLabel() {']) {
    const at = shell.indexOf(`\n    ${ head }`, shell.indexOf('  computed: {'));

    assert.doesNotMatch(shell.slice(at, shell.indexOf('\n    },', at)), /inbox/i, `${ head } reads no inbox`);
  }
  assert.doesNotMatch(read('components/LiveMenu.vue'), /inbox/i, 'nor does the menu\'s Live row');
});
