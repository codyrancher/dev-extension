// The notification channels (/tmp/notify-spec/spec.md, criteria 1, 2, 3, 5 and 6): no info or success banners, no
// Rancher growls, an action's result on its own button, no error in a toast, and toasts that follow one set of rules.
// Static checks over the page's code, and the lint rule run over a sample.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.join(PKG, '..', '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

function vueFiles(dir) {
  const out = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(PKG, rel), { withFileTypes: true })) {
      const next = `${ rel }/${ entry.name }`;

      if (entry.isDirectory()) {
        walk(next);
      } else if (/\.(vue|ts)$/.test(entry.name)) {
        out.push(next);
      }
    }
  };

  walk(dir);

  return out;
}

const PAGE_CODE = [...vueFiles('components'), ...vueFiles('pages')];

test('criterion 1: the lint rule refuses an info or success banner, a bound color that can be one, and a banner with no color', async() => {
  const lint = fs.readFileSync(path.join(ROOT, 'scripts', 'lint-ui.mjs'), 'utf8');
  const fn = lint.slice(lint.indexOf('export function bannerColorIssues('), lint.indexOf('\nlet total = 0;'));
  // eslint-disable-next-line no-new-func
  const bannerColorIssues = new Function(`${ fn.replace('export function', 'function') }\nreturn bannerColorIssues;`)();
  const bad = (src) => bannerColorIssues(src).length;

  assert.equal(bad('<UiBanner color="info" label="x" />'), 1);
  assert.equal(bad('<UiBanner\n  v-if="saved"\n  color="success"\n>Saved.</UiBanner>'), 1);
  assert.equal(bad('<UiBanner :color="step.detail ? \'warning\' : \'success\'" />'), 1);
  assert.equal(bad('<UiBanner tone="error" label="x" />'), 1, 'tone is not a UiBanner prop: it draws as info');
  assert.equal(bad('<UiBanner v-if="list.length > 1" color="warning" label="x" />'), 0, 'a > inside a quoted value does not end the tag');
  assert.equal(bad('<UiBanner color="error" :label="error" />'), 0);
  assert.match(lint, /if \(\/\^\(components\|pages\)\\\/\/\.test\(rel\) && rel\.endsWith\('\.vue'\)\) \{\n\s+issues = \[\.\.\.issues, \.\.\.bannerColorIssues\(src\)(, \.\.\.secretInputIssues\(src\))?\];/, 'every page and component, allowlisted or not');
  // What is left is in files another implementer owns, named in the report.
  const left = PAGE_CODE.filter((f) => f.endsWith('.vue') && bannerColorIssues(read(f)).length);

  assert.deepEqual(left.filter((f) => !['components/ChatPane.vue', 'components/home/widgets/DependabotWidget.vue'].includes(f)), []);
});

test('criterion 2: Dev dispatches no Rancher growl from a page or a component', () => {
  const growling = PAGE_CODE.filter((f) => /['"`]growl\//.test(read(f)));

  assert.deepEqual(growling, []);
});

test('criterion 3: each save or start shows its result on its own button, and its error under it', () => {
  const button = read('ui/base/UiButton.vue');

  assert.match(button, /busy: \{\n\s+type:    Boolean,/);
  assert.match(button, /done: \{\n\s+type:    Boolean,/);
  assert.match(button, /:disabled="disabled \|\| busy"\n\s+:aria-busy="busy \? 'true' : undefined"/);
  assert.match(button, /aria-live="polite"/, 'the result is read out, not only drawn');
  // Settings: each Save is Rancher's AsyncButton, which shows Saving and Saved on itself; its error is under it.
  const settings = read('pages/Settings.vue');

  assert.doesNotMatch(settings, /color="success"|label="Saved\."/);
  assert.match(settings, /:aria-describedby="errorAt === 'creds' \? 'settings-error-creds' : undefined"/);
  assert.match(settings, /v-if="error && errorAt === 'creds'"\n\s+id="settings-error-creds"/);
  // The connect sheet (onboarding P3, since it replaced the setup page's Save token): Check and save is busy while
  // the provider is asked, reads Saved on itself, and the outcome is the one line under the field.
  const sheet = read('components/connect/ConnectSheet.vue');

  assert.match(sheet, /:busy="checking"\n\s+:done="saved \|\| copied"/);
  assert.match(sheet, /<UiResultLine\n\s+:id="ids\.result"/);
  // Automations' Run now: in its own row, Starting, then Started for two seconds, or the error until the next press.
  const automations = read('components/automations/AutomationsTab.vue');

  assert.match(automations, /Starting…/);
  assert.match(automations, /Started ✓/);
  assert.match(automations, /Not started: \{\{ ran\[row\.name\]\.error \}\}/);
  assert.match(automations, /:aria-describedby="ran\[row\.name\] && ran\[row\.name\]\.error \? `automation-run-error-\$\{ row\.name \}` : undefined"/);
  // And the button-result helper the rest can use.
  assert.match(read('components/button-result.ts'), /export async function withResult</);
});

test('criterion 5: no error is shown in a toast or a banner that goes away by itself', () => {
  for (const file of PAGE_CODE.filter((f) => f.endsWith('.vue'))) {
    const src = read(file);

    for (const m of src.matchAll(/<UiToast\b([^>]*)>/g)) {
      assert.doesNotMatch(m[1], /tone="error"|role="alert"/, `${ file }: a toast is never an error`);
    }
  }
  assert.doesNotMatch(read('ui/base/UiToast.vue'), /'error'\]\.includes|tone-error/, 'UiToast has no error tone at all');
  // Focus's refusals and failures are `refuse`, kept above the card; `say` is for outcomes.
  const focus = read('pages/Focus.vue');

  for (const line of ['Nothing here can hold a conversation yet.', 'Start the dev server first; then this opens the running build.']) {
    assert.ok(focus.includes(`refuse('${ line }')`), line);
  }
  assert.match(focus, /<UiBanner\n\s+v-if="error"\n\s+color="error"\n\s+closable/);
  // The PR view and the change view keep an error in place, not in a growl or a toast.
  assert.match(read('components/WorkspacePr.vue'), /if \(kind === 'error'\) \{\n\s+prError\.value = /);
  assert.match(read('components/WorkspaceReview.vue'), /if \(kind === 'error'\) \{\n\s+error\.value = message;/);
});

test('criterion 6: one toast at a time, six seconds paused on hover and focus, a polite status', () => {
  const toast = read('ui/base/UiToast.vue');

  assert.match(toast, /role="status"\n\s+aria-live="polite"/);
  assert.match(toast, /duration: \{\n\s+type:    Number,\n\s+default: 6000,/);
  assert.match(toast, /@mouseenter="hold"\n\s+@mouseleave="release"\n\s+@focusin="hold"\n\s+@focusout="release"/);
  assert.match(toast, /if \(current && current !== this\) \{\n\s+current\.dismiss\(\);/, 'a newer toast puts the older one away');
  assert.match(toast, /validator: \(v\) => \['default', 'info', 'success'\]\.includes\(v\)/, 'what callers pass is accepted');
  // Callers leave the timing to it.
  assert.doesNotMatch(read('pages/Focus.vue'), /notice\.value = '';\n\s+\}\n\s+\}, 3200\);/);
  assert.doesNotMatch(read('components/strata/UndoToast.vue'), /setTimeout/);
});
