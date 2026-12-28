// The Notes page's backup: when its sheet opens unasked, and what the line at the foot says when nobody answers.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, stub, mount, flush,
} from './sfc-mount-rig.mjs';
import { noteServer, pageStores, setupComponent } from './notes-rig.mjs';
import * as backupView from '../strata/backup-view.mjs';
import * as timeFormat from '../time-format.mjs';

const { h } = Vue;
const NOTE = [{ id: 'one', title: 'One', content: '<p>1</p>' }];
const ui = {
  ...Object.fromEntries(['Page', 'Stack', 'Row', 'Grid', 'UiBanner', 'UiEmptyState', 'UiText', 'UiRadioGroup', 'UiCombobox', 'UiInput', 'UiSpinner', 'UiCode', 'UiIcon', 'UiLink'].map((name) => [name, stub(name)])),
  UiButton: stub('UiButton', { tag: 'button' }),
  UiModal:  stub('UiModal', { slots: ['footer'] }),
};
let page = null;

/** `backup` is dev-api's answer (null: none), `prefs` what is stored, `save` what storing a choice does. */
async function notes({ rows = NOTE, backup, prefs = {}, save = async() => undefined }) {
  const server = noteServer(rows);
  const api = {
    getBackup: async() => {
      if (!backup) {
        throw new Error('no endpoints available for service "dev-api"');
      }

      return backup;
    },
    keepLocal:       async() => undefined,
    checkBackupRepo: async() => '',
  };
  const Backup = setupComponent('components/strata/StrataBackup.vue', {
    vue: Vue, '../../strata/api': { api }, '../../strata/backup-view.mjs': backupView, '../../time-format.mjs': timeFormat, '../../ui': ui,
  });
  const Strata = setupComponent('pages/Strata.vue', {
    vue:                                       Vue,
    '../strata/router':                        { useHostRoute: () => Vue.ref({ query: {} }), useHostRouter: () => ({ push: () => undefined }) },
    '../ui':                                   ui,
    '../components/strata/PinnedBar.vue':      { default: stub('PinnedBar') },
    '../components/strata/SearchBar.vue':      { default: stub('SearchBar') },
    '../components/strata/NoteCard.vue':       { default: stub('NoteCard') },
    '../components/strata/UndoToast.vue':      { default: stub('UndoToast') },
    '../components/strata/StrataBackup.vue':   { default: Backup },
    '../strata/stores':                        pageStores(server),
    '../strata/api':                           { api, STRATA_STORE: '' },
    '../strata/backup-view.mjs':               backupView,
    '../prefs':                                { readPrefs: async() => prefs, patchPrefs: save },
    '../strata/style':                         {},
    '../config/constants':                     {},
  });

  page = mount(() => h(Strata));
  await flush(40);
  const at = (testid) => page.host.querySelector(`[data-testid="${ testid }"]`);

  return {
    asks:  () => !!at('notes-backup-prompt'),
    said:  () => at('strata-backup')?.textContent.replace(/\s+/g, ' ').trim(),
    alert: () => page.host.querySelector('[role="alert"]')?.textContent.trim(),
    async press(text) {
      [...page.host.querySelectorAll('button')].find((b) => b.textContent.trim() === text).click();
      await flush(20);
    },
  };
}

afterEach(() => page?.unmount());

const UNSET = { login: 'octocat', repo: '', local: false };

test('the sheet opens by itself for someone with a note, GitHub connected and nothing chosen', async() => {
  assert.equal((await notes({ backup: UNSET })).asks(), true);
});

for (const [why, given] of [
  ['with no note yet', { rows: [], backup: UNSET }],
  ['with GitHub not connected', { backup: { ...UNSET, login: '' } }],
  ['once a choice was made', { backup: UNSET, prefs: { notesBackup: 'disabled' } }],
  ['with a repository in use, whatever the preferences say', { backup: { ...UNSET, repo: 'octocat/notes' } }],
  ['while nobody answers', { backup: null }],
]) {
  test(`and never ${ why }`, async() => {
    assert.equal((await notes(given)).asks(), false);
  });
}

test('where the notes go could not be read: said in words of its own, with Try again and no repository to choose', async() => {
  assert.equal((await notes({ backup: null })).said(), 'Where your notes are backed up could not be read. Try again');
});

test('a choice that could not be saved is said, and the sheet stays', async() => {
  const refused = async() => {
    throw new Error('dev-api said no');
  };
  const sheet = await notes({ backup: UNSET, save: refused });

  // Its button waits for the repository's name to be checked.
  await new Promise((done) => setTimeout(done, 450));
  await flush(10);
  await sheet.press('Create & enable backup');
  assert.deepEqual([sheet.asks(), sheet.alert()], [true, 'dev-api said no']);
});
