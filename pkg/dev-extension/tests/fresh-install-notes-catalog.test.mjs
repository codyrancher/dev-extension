/**
 * The second fresh install of Workbench 0.3.877 (onboarding-program/fresh-install-2026-12-01b, problems.md): the fixes
 * for the Notes backup sheet (N3, N14, N16), what setup adds to Rancher (N6, N15), and the install steps in the README
 * and the catalog's DETAIL (N9, N10, N17). Each is held to what the write-up said a person needed.
 *
 * `node --test pkg/dev-extension/tests/fresh-install-notes-catalog.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  strataBackupWarning, strataBackupFileText, strataBackupForeignWarning, strataBackupPreview, strataBackupPreviewForeign, strataBackupView,
} from '../strata/backup-view.mjs';
import { strataBackupForeign } from '../strata-backup-owner.mjs';
import { strataBackupCheckRepo, strataBackupForeignSentence } from '../dev-api/strata-backup.mjs';
import { myWorkReadPath } from '../dev-api/my-work-queue.mjs';
import { installCreates, installCreatesText } from '../install-objects.mjs';
import { releasePromoteReadme, RELEASE_PROMOTE_ADDRESS_STYLE } from '../release-promote.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const readRoot = (file) => fs.readFileSync(path.join(here, '..', '..', '..', file), 'utf8');

const OURS = '9264a692-0000-4000-8000-000000000001';
const THEIRS = '5b1e0c3d-0000-4000-8000-000000000002';
const dump = (rancher) => `${ JSON.stringify({ format: 'strata-backup/1', ...(rancher ? { rancher } : {}), notes: [{ id: 'n1', title: 'Ünïcode ✓' }] }, null, 2) }\n`;
// As GitHub's contents API answers a file: base64, broken into lines of 60.
const contents = (text) => ({ content: Buffer.from(text).toString('base64').replace(/(.{60})/g, '$1\n'), encoding: 'base64' });

// ── N3: the sheet warns about another Rancher's notes when the repository is picked ─────────────────────────────────

test('N3: a picked repository holding another Rancher\'s notes is warned about, by the rule dev-api refuses a backup with', () => {
  assert.equal(strataBackupFileText(contents(dump(OURS)).content), dump(OURS), 'GitHub\'s lined base64, as UTF-8');
  assert.equal(strataBackupFileText('%%%'), '', 'not base64');

  const warning = strataBackupForeignWarning('octocat/strata');

  assert.match(warning, /^octocat\/strata already holds another Rancher's notes, and a backup here would replace them\. Choose another repository\.$/);
  // Another Rancher's, by its id; or one written before strata.json named its Rancher, which this one has not backed up to.
  assert.equal(strataBackupWarning('octocat/strata', contents(dump(THEIRS)), { rancher: OURS }), warning);
  assert.equal(strataBackupWarning('octocat/strata', contents(dump('')), { rancher: OURS }), warning);
  // This Rancher's own: by its id, or as the repository its last backup went to.
  assert.equal(strataBackupWarning('octocat/strata', contents(dump(OURS)), { rancher: OURS }), '');
  assert.equal(strataBackupWarning('octocat/strata', contents(dump('')), { rancher: OURS, state: { repo: 'octocat/strata', backedUpAt: '2026-12-01T00:00:00Z' } }), '');
  assert.equal(strataBackupWarning('octocat/strata', contents(dump('')), { rancher: OURS, state: { repo: 'octocat/strata' } }), warning, 'chosen but never written there is not known');
  // Nothing to warn about: no strata.json (or it could not be read), or a file that is not a Strata backup.
  assert.equal(strataBackupWarning('octocat/strata', null, { rancher: OURS }), '');
  assert.equal(strataBackupWarning('octocat/strata', contents('{"name":"other"}'), { rancher: OURS }), '');
  assert.equal(strataBackupWarning('', contents(dump(THEIRS)), { rancher: OURS }), '');

  // One rule for both: the page's warning and dev-api's refusal agree on every case above.
  for (const [text, known] of [[dump(THEIRS), false], [dump(''), false], [dump(''), true], [dump(OURS), false]]) {
    assert.equal(!!strataBackupWarning('o/r', contents(text), { rancher: OURS, state: known ? { repo: 'o/r', backedUpAt: 'x' } : null }), strataBackupForeign(text, { rancher: OURS, known }));
  }
  const backup = read('dev-api/strata-backup.mjs');

  assert.match(backup, /^import \{ strataBackupForeign \} from '\.\.\/strata-backup-owner\.mjs';$/m, 'dev-api inlines the shared rule');
  assert.doesNotMatch(backup, /function strataBackupForeign\(/, 'and keeps no copy of its own');
  assert.match(read('strata/backup-view.mjs'), /^import \{ strataBackupForeign \} from '\.\.\/strata-backup-owner\.mjs';$/m);
});

test('N3: dev-api reads a repository\'s strata.json for the page, and nothing else of its contents', async() => {
  assert.equal(myWorkReadPath('/repos/octocat/strata/contents/strata.json'), '/repos/octocat/strata/contents/strata.json');
  for (const no of ['/repos/octocat/strata/contents/notes/a.md', '/repos/octocat/strata/contents/strata.json?ref=main', '/repos/octocat/strata/contents/', '/repos/octocat/../x/contents/strata.json']) {
    assert.equal(myWorkReadPath(no), '', no);
  }
  // The refusal on write is unchanged: the same file, the same rule, after the press.
  const gh = (file) => async() => (file ? { status: 200, body: file } : { status: 404, body: {} });

  assert.equal(await strataBackupCheckRepo({ gh: gh(contents(dump(THEIRS))), repo: 'octocat/strata', rancher: OURS }), strataBackupForeignSentence('octocat/strata'));
  assert.equal(await strataBackupCheckRepo({ gh: gh(contents(dump(OURS))), repo: 'octocat/strata', rancher: OURS }), '');
});

test('N3: the page reads the file through dev-api and this Rancher\'s id, and the sheet holds Enable while it checks or warns', () => {
  const api = read('strata/api.ts');

  assert.match(api, /devFetch\(devApiUrl\(`\/github\/read\?path=\$\{ enc\(`\/repos\/\$\{ repo \}\/contents\/strata\.json`\) \}`\), \{ timeoutMs: 20_000 \}\)\.catch\(\(\) => null\)/);
  assert.match(api, /devFetch\(`\$\{ clusterBase\('local'\) \}\/api\/v1\/namespaces\/kube-system`/, 'the id dev-api writes: the local cluster\'s kube-system uid');
  assert.match(api, /if \(state\?\.repo === repo && state\?\.backedUpAt\) \{\n\s+return '';/, 'its own repository is not read');

  const page = read('pages/Strata.vue');

  assert.match(page, /watch\(\[chosenBackupRepo, backupMode, showBackupPrompt, backupReading\], \(\) => \{/);
  assert.match(page, /await api\.checkBackupRepo\(repo, backupState\.value\)\.catch\(\(\) => ''\)/);
  assert.match(page, /if \(repoChecking\.value === repo\) \{\n\s+repoWarning\.value = warning;/, 'an answer for a repository no longer picked is dropped');
  assert.match(page, /:disabled="backupBusy \|\| backupReading \|\| \(backupMode !== 'local' && \(!repoValid \|\| !!repoChecking \|\| !!repoWarning\)\)"/);
  assert.match(page, /v-if="repoWarning"\n\s+as="p"\n\s+size="sm"\n\s+tone="error"\n\s+role="alert"\n\s+data-testid="notes-backup-foreign"/);
  assert.match(page, /\{\{ repoChecking \? `Checking \$\{ repoChecking \} for notes…` : 'You can change this later\.' \}\}/);

  // A capture of the warning on a Rancher that has none to give: drawn as a new Rancher's, every pick another's.
  assert.equal(strataBackupPreviewForeign('?notes-backup-preview=foreign'), true);
  assert.equal(strataBackupPreviewForeign('?notes-backup-preview=unset'), false);
  assert.deepEqual(strataBackupView(strataBackupPreview('?notes-backup-preview=foreign', { repo: 'octocat/strata', local: false, backedUpAt: 'x' })), { mode: 'unset', repo: '' });
  assert.match(page, /strataBackupPreviewForeign\(window\.location\.search\) \? strataBackupForeignWarning\(repo\)/);
});

// ── N14: "Choose a repository" opens the sheet at the press ─────────────────────────────────────────────────────────

test('N14: the sheet opens at the press and then reads what it starts on; GitHub\'s repository list comes after, and a second press changes nothing', () => {
  const page = read('pages/Strata.vue');
  const open = page.slice(page.indexOf('async function openBackupPrompt()'), page.indexOf('let repoCheckTimer'));

  assert.ok(open.indexOf('showBackupPrompt.value = true;') < open.indexOf('await api.getBackup()'), 'drawn before anything is awaited');
  assert.match(open, /if \(showBackupPrompt\.value\) \{\n\s+return;\n\s+\}/);
  assert.match(open, /await api\.getBackup\(\)\.catch\(\(\) => null\)/, 'the quick read: no repository list');
  assert.match(open, /api\.getBackup\(\{ repos: true \}\)\.then\(\(more\) => \{\n\s+if \(opening === openings\) \{\n\s+backupRepos\.value = more\?\.repos \|\| \[\];/, 'the list after, not awaited');
  assert.doesNotMatch(open, /await api\.getBackup\(\{ repos: true \}\)/);
  assert.match(page, /<UiSpinner\n\s+v-if="backupReading"\n\s+size="sm"\n\s+label="Reading your GitHub connection…"/);
});

// ── N16: the owner in front of the new repository's name stays on one line ──────────────────────────────────────────

test('N16: "<login> /" in front of the new repository\'s name does not wrap', () => {
  assert.match(read('pages/Strata.vue'), /<UiText\n\s+tone="muted"\n\s+nowrap\n\s+>\n\s+\{\{ backupLogin \}\} \/\n/);
  assert.match(read('ui/base/UiText.vue'), /&--nowrap \{\n\s+white-space: nowrap;\n\s+flex-shrink: 0;/);
});

// ── N6: Apps Plus is named as Workbench's, and the App builder is where apps are ────────────────────────────────────

test('N6: setup, the README and the Apps Plus page say Apps Plus is Workbench\'s and what it is for', () => {
  const types = installCreates().find((i) => i.id === 'types');

  assert.match(types.text, /Rancher's side menu lists them as Apps Plus, where you can read or change them, and its App builder makes a template from resources you pick\./);
  assert.match(installCreatesText(), /Apps Plus/, 'the copied list for an approver says so too');
  assert.match(readRoot('README.md'), /\n- \*\*Apps Plus:\*\* Setup adds \*\*Apps Plus\*\* to Rancher's side menu: the templates Workbench makes workspaces, tools and test Ranchers from, which you can read or change there\. Its \*\*App builder\*\* makes a template from resources you pick\.\n/);
  // Rancher's own line over a list (TypeDescription) for the Apps list.
  assert.match(read('l10n/en-us.yaml'), /\ntypeDescription:\n {2}appsplus\.io\.app: Part of Workbench\. [^\n]+App builder[^\n]+\n/);
});

test('N6: the App builder\'s button is in the header on Apps Plus\'s pages only, and Add to Application only while the builder is open', () => {
  const main = read('main.ts');

  assert.match(main, /plugin\.addAction\(ActionLocation\.HEADER, \{ product: \[APPS_PLUS_PRODUCT\] \}, \{\n\s+labelKey: {3}'appsPlus\.builder\.title'/);
  assert.match(main, /import \{ ADD_TO_APP_ACTION, PRODUCT_NAME as APPS_PLUS_PRODUCT \} from '\.\/config\/types';/);
  assert.match(main, /action: {3}ADD_TO_APP_ACTION,[\s\S]{0,140}enabled: {2}\(\) => builder\.open,/);
  assert.match(read('config/types.ts'), /export const PRODUCT_NAME = 'apps-plus';/);
  assert.match(read('apps-plus-product.ts'), /ifHaveType: {10}APP,/, 'and Apps Plus itself is in the side menu only once setup made its types');
});

// ── N15: the App builder is a drawer docked at the left, laid out ───────────────────────────────────────────────────

test('N15: the builder is a DockPanel at the left edge, the page moves over by its width except on a phone, and its words are inside its padding', () => {
  const panel = read('components/BuilderPanel.vue');

  assert.match(panel, /<DockPanel\n\s+v-if="builder\.open"\n\s+placement="left"\n\s+layer="page"\n\s+:size="builder\.width"\n\s+:dragging="!!drag"\n\s+@grab="onGrab"\n\s+>/);
  // Under Rancher's dialogs (53), as the drawer was before it lost its place: a confirm is never cut off by its edge.
  assert.match(read('ui/layout/DockPanel.vue'), /&--layer-page \{\n\s+z-index: 50;\n\s+\}/);
  assert.match(read('ui/layout/DockPanel.vue'), /`ui-dock-panel--layer-\$\{ layer \}`/);
  assert.match(panel, /<\/DockPanel>\n<\/template>/);
  assert.doesNotMatch(panel, /<Box @mousedown/, 'the grip is DockPanel\'s');
  assert.match(panel, /onGrab\(_edge, event\) \{\n\s+this\.drag = \{ startX: event\.clientX, width: this\.builder\.width \};/);
  // Every notice is inside the padded, scrolling body, not on the drawer's edge.
  const body = panel.slice(panel.indexOf('<Box\n        pad="3"\n        fill\n        scroll="y"\n      >'));

  for (const key of ['appsPlus.builder.appGone', 'appsPlus.builder.pickFirst', 'appsPlus.builder.skipped', 'saved.message', 'appsPlus.builder.empty']) {
    assert.ok(body.includes(key), key);
  }
  assert.match(read('ui/layout/DockPanel.vue'), /&--left \{\n\s+left: {9}0;\n\s+top: {10}0;/);
  assert.match(read('builder/overlay.ts'), /`@media \(min-width: 761px\) \{ \.dashboard-root \{ padding-left: \$\{ builder\.width \}px; \} \}`/);
});

// ── N9, N10, N17: the install steps, in the README and the catalog's DETAIL ─────────────────────────────────────────

test('N9, N10: both READMEs name the form\'s button as v2.16 does and say how long the repository takes', () => {
  const readme = readRoot('README.md');

  assert.match(readme, /copy these values and click \*\*Add Repository\*\* \(\*\*Create\*\* on v2\.10 to v2\.14\):/);
  // "Downloading for up to three minutes" was Rancher v2.16's clone failing and retrying (2026-12-03); the Helm index
  // is read in seconds, and so is the Git route's clone once the branch holds the charts alone and the repository no tags.
  assert.match(readme, /3\. Wait until the repository is \*\*Active\*\*, which takes a few seconds, then/);
  assert.doesNotMatch(readme, /click \*\*Create\*\*:|a minute or two|Downloading|three minutes/);

  const chart = releasePromoteReadme(readRoot('scripts/chart-readme.md'), { repo: 'octo-org/dev-extension' });

  assert.match(chart, /fill in these fields and click \*\*Add Repository\*\* \(\*\*Create\*\* on v2\.10 to v2\.14\):/);
  assert.match(chart, /3\. Wait until the repository is \*\*Active\*\*, which takes a few seconds, then/);
  assert.doesNotMatch(chart, /click \*\*Create\*\*:|a minute or two|Downloading|three minutes/);
});

test('N17, lap 3b P6: the catalog\'s DETAIL has each address alone in a block at the panel\'s full width, which never wraps', () => {
  const chart = releasePromoteReadme(readRoot('scripts/chart-readme.md'), { repo: 'octo-org/dev-extension' });
  const lines = chart.split('\n');
  const blocks = lines.map((l, i) => (l.startsWith('<pre') ? i : -1)).filter((i) => i >= 0);
  const block = (address) => `<pre style="${ RELEASE_PROMOTE_ADDRESS_STYLE }"><code style="${ RELEASE_PROMOTE_ADDRESS_STYLE }">${ address }</code></pre>`;

  assert.deepEqual(blocks.map((at) => lines.slice(at - 2, at + 1)), [
    ['**Index URL:**', '', block('https://raw.githubusercontent.com/octo-org/dev-extension/charts')],
    ['**Git Repo URL:**', '', block('https://github.com/octo-org/dev-extension')],
  ], 'one block for each address, holding only the address');
  assert.equal(lines.filter((l) => l.startsWith('```')).length, 0, 'and no other block');
  // Out of the numbered list (no indent), so no list padding narrows them: the steps go on at 3.
  assert.match(chart, /\n\n\*\*Name:\*\* `workbench`\n\n\*\*Index URL:\*\*\n\n<pre /);
  assert.match(chart, /\n\*\*Git Branch:\*\* `charts`\n\n3\. Wait until/);
  // At the DETAIL panel's 13.5px Roboto Mono (0.6em a character) the raw index address is wider than the ~433px inside
  // the block, and Rancher's ChartReadme.vue gives every pre and code `white-space: break-spaces; word-break:
  // break-word`, so it broke after "dev-" (lap 3b's P6). The block's own style keeps it on one line and scrolls it:
  // Rancher's sanitizer (purifyHTML) limits tags, not attributes, and pre and code are among its tags.
  assert.ok('https://raw.githubusercontent.com/octo-org/dev-extension/charts'.length * 13.5 * 0.6 > 433);
  assert.match(RELEASE_PROMOTE_ADDRESS_STYLE, /white-space: pre;.*overflow-x: auto;.*word-break: normal/);
  assert.doesNotMatch(chart, /\u00ad|\u200b|&shy;|<wbr/, 'nothing that would be copied with the address');
});
