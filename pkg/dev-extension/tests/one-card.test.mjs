// One box, one heading and one page header. Every box with a title row is a design/Section.vue
// drawn `boxed` (which is a design/Card.vue), every option card a Card, every page's title a
// design/PageHeader.vue - so a component that writes its own h1, its own bordered panel with an
// h3 in it, or its own head that folds on Enter and Space is starting a second one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(root, file));
// The markup, without its comments: a comment explaining why something is not a <header> is not one.
const template = (file) => {
  const text = source(file);

  return text.slice(text.indexOf('<template>'), text.lastIndexOf('</template>')).replace(/<!--[\s\S]*?-->/g, '');
};

function vueFiles(dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : vueFiles(rel);
    }

    return entry.name.endsWith('.vue') ? [rel] : [];
  });
}

const ALL = ['components', 'pages', 'detail', 'list', 'edit', 'design', 'ui/layout'].filter((dir) => exists(dir)).flatMap(vueFiles);

test('the box, the heading and the page header live in ui/layout/, and the old ones are gone', () => {
  for (const file of ['ui/layout/Card.vue', 'ui/layout/Section.vue', 'ui/layout/PageHeader.vue', 'ui/layout/Page.vue']) {
    assert.ok(exists(file), file);
  }
  assert.equal(exists('components/DevPage.vue'), false, 'the page frame is ui/layout/Page.vue');
  assert.ok(ALL.every((file) => !source(file).includes('DevPage')));

  // A note's or a label's title bar is not a page header, and is not named like one.
  assert.equal(exists('components/strata/PageHeader.vue'), false);
  assert.ok(exists('components/strata/TitleBar.vue'));
  for (const file of ['components/strata/NoteEditor.vue', 'components/strata/LabelView.vue']) {
    assert.match(source(file), /import TitleBar from '\.\/TitleBar\.vue';/, file);
  }

  // Rancher draws every bare HEADER as a 48px grid, so none of the three may be one.
  for (const file of ['ui/layout/Card.vue', 'ui/layout/Section.vue', 'ui/layout/PageHeader.vue', 'ui/layout/Page.vue']) {
    assert.doesNotMatch(template(file), /<header\b/, file);
  }
});

test('no page draws its own title and lede: the one h1 is PageHeader\'s', () => {
  const h1 = ALL.filter((file) => /<h1\b/.test(source(file)));

  assert.deepEqual(h1, [path.join('ui', 'layout', 'PageHeader.vue')]);
  for (const file of ALL) {
    assert.doesNotMatch(source(file), /class="subheader\b/, `${ file } writes a page's lede by hand`);
  }
  for (const file of ['pages/MyWork.vue', 'pages/WorkspacesPage.vue', 'pages/Settings.vue', 'pages/Tools.vue', 'pages/Automations.vue', 'pages/AutomationEdit.vue', 'pages/Strata.vue']) {
    assert.match(source(file), /import\s+(?:Page\s+from\s+'\.\.\/design\/Page\.vue'|\{[^}]*\bPage\b[^}]*\}\s+from\s+'\.\.\/ui')/, file);
    assert.match(template(file), /<Page\b/, file);
  }
  assert.match(template('pages/Skills.vue'), /<PageHeader :title="skill\.name">/, 'the skill being edited heads its column');
});

test('Settings is Sections: the head that folds is written once, in Section, and every test id stays', () => {
  const settings = template('pages/Settings.vue');

  assert.match(settings, /<Section[^>]*\bboxed\b[^>]*\bcollapsible\b/);
  // Onboarding P4: Skills is one row saying where they come from (SkillsRow), and its Open skills is the page.
  assert.match(settings, /<Section\n\s*boxed\n\s*title="Skills"\n\s*icon="icon-file"[\s\S]{0,200}>\n\s*<SkillsRow \/>/, 'Skills is its row');
  assert.match(settings, /<Section\n\s*(?:v-if="isAdmin"\n\s*)?boxed\n\s*go\n\s*title="Filesystem"[\s\S]*?@go="showFiles = true"/, 'Filesystem opens its dialog');
  assert.match(settings, /variant="label"/, 'a group of fields is headed by a caption');
  assert.doesNotMatch(settings, /role="button"|@keydown\.space|dev-settings__card|dev-settings__group-title/);
  for (const id of ['settings-creds-toggle', 'settings-cli-toggle', 'settings-team-toggle', 'settings-team', 'settings-team-list', 'settings-skills', 'settings-files']) {
    assert.match(settings, new RegExp(`(data-testid|head-testid)="${ id }"`), id);
  }

  const section = source('ui/layout/Section.vue');

  assert.match(section, /:role="pressable \? 'button' : undefined"/);
  assert.match(section, /:aria-expanded="collapsible \? String\(shown\) : undefined"/);
  assert.match(section, /@keydown\.enter="onKey"\n\s*@keydown\.space="onKey"/);
});

test('the titled panels are boxed Sections, not boxes of their own', () => {
  const panels = {
    'pages/Tools.vue':                        /dev-tools__tool\b|dev-tools__head\b/,
    'components/automations/SourcesTab.vue':  /source__head|class="source\b/,
    'pages/AutomationEdit.vue':               /agent-edit__section|<h3>/,
    'components/WorkspaceShare.vue':          /workspace-share__card|workspace-share__head\b/,
    'detail/appsplus.io.appinstance.vue':     /cluster-panel/,
  };

  for (const [file, gone] of Object.entries(panels)) {
    assert.match(template(file), /<Section[^>]*\bboxed\b/, file);
    assert.doesNotMatch(source(file), gone, file);
  }
  // The static sites were a boxed Section each until 2026-12-05; a share is now one row of a boxed list (its icon, its
  // name and its link: static-share-sheet.test.mjs), and still no box of its own.
  assert.match(template('components/WorkspaceTools.vue'), /<UiListRow\n\s*v-for="site in sites"/);
  assert.doesNotMatch(source('components/WorkspaceTools.vue'), /workspace-tools__site[" ]|workspace-tools__site-(head|name)/);
});

test('an option card is a Card that is interactive and selected', () => {
  const options = {
    'components/RancherPicker.vue':  /rancher-picker__row\b/,
    'components/WorkspaceTools.vue': /workspace-tools__choice"|workspace-tools__choices/,
    'pages/AutomationEdit.vue':      /agent-edit__kind--on/,
  };

  for (const [file, gone] of Object.entries(options)) {
    assert.match(template(file), /<Card[^>]*\binteractive\b/, file);
    assert.doesNotMatch(source(file), gone, file);
  }
  assert.match(template('components/RancherPicker.vue'), /:selected="row\.ready && row\.value === selected"/);
  assert.match(template('pages/AutomationEdit.vue'), /:selected="def\.action === 'agent'"/);

  const note = template('components/strata/NoteCard.vue');

  assert.match(note, /<Card\n\s*as="article"\n\s*interactive/);
  assert.match(note, /data-testid="strata-note-card"/);
});

test('the workspace page has one actions row, not captioned strips, and the phone stylesheet has one page class', () => {
  const rail = template('components/WorkspaceRail.vue');

  // ── workspace design (2026-11-27) ── "ACTIONS" and "FOR REVIEW" were two captioned cards of chrome
  // before the conversation; the actions and the review links are one row now, and a phone's
  // conversations are a list of rows rather than a captioned box of split buttons.
  assert.equal((rail.match(/<Section\n\s*(v-if="[^"]*"\n\s*)?boxed\n\s*inline\n\s*variant="label"/g) || []).length, 0, 'no captioned strips');
  assert.match(rail, /<Stack\n\s*v-if="narrow"\n\s*gap="3"\n\s*role="list"\n\s*aria-label="Conversations"/);
  assert.doesNotMatch(rail, /title="Actions"/);
  assert.doesNotMatch(rail, /'For review' : 'Reading…'/);
  // Desktop lays out in a Row; on a phone the action sits in a bottom StickyBar (F18.8) when steps apply.
  assert.match(rail, /<Row\n\s*v-if="!narrow"\n\s*:gap="5"[\s\S]{0,160}data-testid="dev-stage-row"/, 'the desktop row lays out in a Row');
  assert.match(rail, /<StickyBar\n\s*v-if="narrow && \(railShown \|\| railReading\) && steps\.length"\n\s*edge="bottom"[\s\S]{0,160}data-testid="dev-stage-phone-bar"/, 'the phone action sits in a bottom StickyBar');
  // No Tools strip (2026-11-26): the static site share is one of the review links (Phase 6 adds a stacked Tools sheet modal, not a strip).
  assert.doesNotMatch(template('components/WorkspaceTools.vue'), /<Section[^>]*title="Tools"/);
  assert.match(template('components/WorkspaceTools.vue'), /^<template>\n(?:\s*<!--[\s\S]*?-->\n)?\s*<UiLinkAction\n(?:\s*v-if="[^"]*"\n)?\s*:title="STATIC_SHARE_COPY\.what"/);

  for (const file of ['components/WorkspaceRail.vue', 'components/WorkspaceTools.vue', 'design/mobile.css']) {
    assert.doesNotMatch(source(file), /group-label|came-back-label|workspace-tools__label|workspace-tools--inline/, file);
  }

  const mobile = source('design/mobile.css');

  // A phone's page scrolls in the shell's main, and Page says so itself: the sheet names no page.
  assert.match(source('ui/layout/Page.vue'), /@media \(max-width: 760px\) \{[\s\S]{0,200}\.ui-page \{[^}]*overflow-y: visible;/);
  assert.doesNotMatch(mobile, /\.dev-page\b/);
  assert.doesNotMatch(mobile, /\.dev-my-work\b|\.dev-settings\b|\.agent-cards\b|\.dev-create\b|\.agent-edit\b|\.dev-tools__tool\b/);
});

test('a heading over part of a page is a Section, not an h3 or a span with a class of its own', () => {
  const gone = {
    // My Work's headings are its widgets' frames since the editable home (2026-11-26).
    'components/home/HomeFrame.vue':            /<h3\b|dev-my-work__count/,
    'components/automations/AutomationsTab.vue': /<h4\b/,
    'components/automations/EventsTab.vue':      /<h4\b/,
    'components/automations/RunLog.vue':         /run-log__label/,
    'components/JiraTriage.vue':                 /jira-triage__head\b/,
    'components/strata/LabelView.vue':           /<h4\b/,
    'components/BuilderPanel.vue':               /group__kind/,
    'edit/appsplus.io.appinstance.vue':          /section__title/,
  };

  for (const [file, pattern] of Object.entries(gone)) {
    assert.doesNotMatch(source(file), pattern, file);
    assert.match(template(file), /<Section\b/, file);
  }
  assert.doesNotMatch(source('components/WorkspaceRail.vue'), /workspace-rail__section-title/);
});

test('the page\'s chips and links set their own line height, not Rancher\'s 40px for every button', () => {
  const rail = template('components/WorkspaceRail.vue');
  const tools = template('components/WorkspaceTools.vue');
  const chip = source('ui/base/UiChip.vue');
  const link = source('ui/base/UiLinkAction.vue');

  assert.match(rail, /<UiChip\b/);
  // ── workspace design (2026-11-27) ── the review links are UiLinkAction: 28 tall, 13/18.
  assert.match(tools, /<UiLinkAction\b/);
  assert.match(chip, /line-height:\s+1\.3;/);
  assert.match(link, /min-height:\s+var\(--dev-control-sm\);/);
  assert.match(link, /line-height:\s+var\(--dev-font-md-lh\);/);
});
