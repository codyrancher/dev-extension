/**
 * The fresh-install loop's first lap of Workbench 0.3.878 (onboarding-program/loop/lap1/problems.md): the fixes for
 * P1 to P4, each held to what the write-up said a person needed.
 *
 * `node --test pkg/dev-extension/tests/fresh-install-lap1.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TASKS, nextUpRowActions, faceRuleOf, faceDoes,
} from '../next-up.mjs';
import { FIRST_RUN_EMPTY, FIRST_RUN_DESCRIPTIONS } from '../first-run-copy.mjs';
import { srSentences } from '../sr-text.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');

// ── P2: every Next up card's spoken text says what its face does ─────────────────────────────

/** A card of `task` in each shape a face can take: no workspace on a pull request, its workspace, an issue, a drawer agent. */
function shapesOf(task) {
  const pr = {
    task, key: `${ task }:pr`, repo: 'o/r', number: 12, url: 'https://github.com/o/r/pull/12', subject: 'o/r#12', data: {},
  };

  return [
    ['a pull request with no workspace', pr],
    ['its workspace', { ...pr, key: `${ task }:ws`, workspace: 'lte-pr-12' }],
    ['an issue with no workspace', {
      task, key: `${ task }:issue`, repo: 'o/r', number: 7, url: 'https://github.com/o/r/issues/7', subject: 'issue:o/r#7', origin: 'issue', data: {},
    }],
    ['a drawer conversation', {
      task, key: `${ task }:conv`, conversation: 'agent-1', data: {},
    }],
  ];
}

/** What a face of each rule does, said independently of faceDoes: the press runPrimary makes for that rule. */
const SAYS = {
  start:     (item) => (item.workspace ? /^starts your agent in its workspace$/ : /^makes a workspace and starts your agent on it$/),
  pr:        () => /^opens the pull request( at [a-z ]+| at (Send|Mark ready))?$/,
  workspace: () => /^opens its workspace( at the [a-z ]+)?$/,
  drawer:    () => /^opens its conversation in the agent drawer$/,
  place:     () => /^opens GitHub in a new tab$/,
  delete:    () => /^checks its workspace for work GitHub does not have, then asks before deleting it$/,
};

test('P2: for every task kind and every shape, the spoken text is the face\'s own press, and only a start says it makes a workspace', () => {
  let checked = 0;

  for (const task of Object.keys(TASKS)) {
    for (const [shape, item] of shapesOf(task)) {
      const { primary } = nextUpRowActions(item);
      const rule = faceRuleOf(item);
      const does = faceDoes(item, primary);
      const where = `${ task }, ${ shape } (${ rule })`;

      assert.equal(primary.rule, rule, where);
      assert.ok(does, `${ where }: says something`);
      assert.match(does, SAYS[rule](item), where);
      if (!(rule === 'start' && !item.workspace)) {
        assert.doesNotMatch(does, /makes a workspace/, `${ where }: no workspace is made`);
      }
      if (rule !== 'start') {
        assert.doesNotMatch(does, /starts your agent/, `${ where }: no agent is started`);
      }
      assert.equal(faceDoes(item), does, `${ where }: the default primary is the card's own`);
      checked++;
    }
  }
  assert.equal(checked, Object.keys(TASKS).length * 4);
});

test('P2: "See the new commits" starts a workspace when none exists and opens it when one does, and a PR-rule card says it opens the pull request', () => {
  const item = {
    task: 'review-response', key: 'k', repo: 'o/r', number: 12, url: 'https://github.com/o/r/pull/12', subject: 'o/r#12', data: {},
  };
  const { primary } = nextUpRowActions(item);

  assert.equal(primary.label, 'See the new commits');
  assert.equal(primary.rule, 'start');
  assert.equal(faceDoes(item, primary), 'makes a workspace and starts your agent on it');
  assert.equal(srSentences([TASKS['review-response'].label, faceDoes(item, primary), 'waiting 3 d']), 'New commits since your review. Makes a workspace and starts your agent on it. Waiting 3 d.');
  // With its workspace, the same card opens the workspace at the new commits.
  assert.equal(faceDoes({ ...item, workspace: 'lte-pr-12' }), 'opens its workspace at the new commits');
  // A PR-rule card with no workspace (e.g. behind) still says it opens the pull request, not that it makes a workspace.
  const behind = {
    task: 'behind', key: 'k2', repo: 'o/r', number: 12, url: 'https://github.com/o/r/pull/12', subject: 'o/r#12', data: {},
  };
  const behindPrimary = nextUpRowActions(behind).primary;

  assert.equal(behindPrimary.rule, 'pr');
  assert.equal(faceDoes(behind, behindPrimary), 'opens the pull request at its merge box');
});

test('P2: a face that starts nothing yet says nothing, and "Open it" after a start opens what it started', () => {
  assert.equal(faceDoes({ task: 'review-asked', key: 'k', number: 3, repo: 'o/r', data: { checking: true } }), '', 'not read yet: disabled');
  assert.equal(faceDoes({ task: 'issue-not-started', key: 'k' }, { id: 'open-started', label: 'Open it', opens: true }), 'opens its workspace at the conversation it started');
  assert.equal(faceDoes({ task: 'pr-red', key: 'k' }, null), '');
});

test('P2: the card reads its words from the face it draws, the face\'s name too, and no first-time sentence is added on top', () => {
  const vue = read('components/home/widgets/NextUpWidget.vue');

  assert.match(vue, /return srSentences\(\[this\.stateOf\(item, group\), this\.faceDoesOf\(item\), /, 'the hidden facts say what the face does');
  assert.match(vue, /const does = this\.faceDoesOf\(item\);\n\n\s+return `\$\{ this\.primaryOf\(item\)\.label \|\| 'Counting the findings' \}: \$\{ this\.cardTitle\(item\) \}\$\{ does \? `, \$\{ does \}` : '' \}`;/, 'the face\'s accessible name ends with the same words');
  // The face as runAction decides it: the card's own primary, or the person's prompt or script started.
  assert.match(vue, /faceDoesOf\(item\) \{\n\s+const face = this\.buttonOf\(item\)\.face;\n\n\s+if \(!face \|\| face\.own\) \{\n\s+return faceDoes\(item, this\.primaryOf\(item\)\);\n\s+\}\n\n\s+return face\.kind === 'builtin' \? '' : faceDoes\(item, \{ rule: 'start' \}\);/);
  assert.doesNotMatch(vue, /whyWithFirstTime|startsWork|TASKS\[item\.task\]\?\.primary/, 'nothing reads what a task starts from its table any more');
  assert.doesNotMatch(read('first-run-copy.mjs'), /whyWithFirstTime|FIRST_RUN_MAKES/);
});

test('P2: Next up\'s own description no longer says every button makes a workspace', () => {
  // The Workbench's own words since 2026-12-01 (our fork), which say no more about its buttons than this did.
  assert.equal(FIRST_RUN_DESCRIPTIONS['next-up'], 'Everything you are working on and reviewing, with a workspace or without, what waits on you first.');
  assert.doesNotMatch(FIRST_RUN_DESCRIPTIONS['next-up'], /button|makes a workspace/);
  assert.doesNotMatch(FIRST_RUN_EMPTY['next-up'], /makes a workspace/);
  assert.match(FIRST_RUN_EMPTY['next-up'], /A card's button takes you to what needs you, or starts your agent on it\. Nothing is waiting on you right now\.$/);
});

// ── P1: the agent panel on a phone ──────────────────────────────────────────────────────────

test('P1: the agent panel has its own close at every width, which hides it and ends nothing', () => {
  const vue = read('components/AgentPanel.vue');
  const extras = vue.slice(vue.indexOf('<template #tab-row-extras>'), vue.indexOf('</template>', vue.indexOf('<template #tab-row-extras>')));

  assert.match(extras, /<UiIconButton\n\s+icon="icon-close"\n\s+size="bar"\n\s+aria-label="Close the agent panel"\n\s+hint="Close the agent panel \(Ctrl\+Shift\+`\)\. Your conversations keep running\."\n\s+data-testid="agent-panel-close"\n\s+@click="hide"\n\s+\/>/);
  assert.doesNotMatch(extras.slice(extras.indexOf('agent-panel-close') - 300, extras.indexOf('agent-panel-close')), /v-if|narrow/, 'drawn at every width');
  assert.match(vue, /hide\(\) \{\n\s+this\.setOpen\(false\);\n\s+\},/, 'hiding is closing the panel, as the chord does');
  assert.match(vue, /remember\(\) \{/, 'and remembered, so a reload leaves it closed');
  assert.doesNotMatch(vue, /there is no X|has no close control of its own/);
});

test('P1: on a phone the pages menu is drawn over the agent panel, and dialogs still over both', () => {
  const shell = read('ui/layout/AppShell.vue');
  const phone = shell.slice(shell.indexOf('@media (max-width: 760px)'));
  const nav = phone.slice(phone.indexOf('.ui-shell__nav {'), phone.indexOf('}', phone.indexOf('.ui-shell__nav {')));
  const tokens = read('design/tokens.css');
  const z = (name) => Number(tokens.match(new RegExp(`${ name }:\\s+(\\d+);`))[1]);

  assert.match(nav, /z-index:\s+calc\(var\(--dev-z-panel, 400\) \+ 2\);/);
  assert.match(read('ui/layout/DockPanel.vue'), /z-index:\s+var\(--dev-z-panel, 400\);/, 'the panel stays in its band');
  assert.ok(z('--dev-z-panel') + 2 < z('--dev-z-modal'), 'a dialog opened from the menu still comes up over it');
});

// ── P3: no "sidebar" that is not there ──────────────────────────────────────────────────────

/** Every .vue file of the page, outside node_modules and the tests. */
function vueFiles(dir = path.join(here, '..')) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'tests' || entry.name.startsWith('.')) {
      return [];
    }
    const full = path.join(dir, entry.name);

    return entry.isDirectory() ? vueFiles(full) : (entry.name.endsWith('.vue') ? [full] : []);
  });
}

test('P3: no template tells a person to look in a sidebar, which Workbench no longer has', () => {
  const found = [];

  for (const file of vueFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    const template = text.slice(text.indexOf('<template'), text.lastIndexOf('</template>')).replace(/<!--[\s\S]*?-->/g, '');

    for (const line of template.split('\n')) {
      if (/\bside ?bar\b/i.test(line)) {
        found.push(`${ path.relative(path.join(here, '..'), file) }: ${ line.trim() }`);
      }
    }
  }
  assert.deepEqual(found, []);
});

test('P3: Rancher (master) says which Ranchers it can go in front of and where one is made', () => {
  const tools = read('pages/Tools.vue');

  assert.match(tools, /It runs in front of a Rancher that Apps Plus made, one with a public node, so its link opens from anywhere\./);
  assert.match(tools, /return \{ label: 'Not installed', tone: 'muted' \};/, 'said once, as its status');
  assert.match(tools, /None is up yet\. Make one in Apps Plus from its rancher-single App, then pick it here\./);
  assert.match(tools, /No other Rancher that Apps Plus made is up with a public node\./);
  // An EC2 Rancher has no cluster here, which is why the agent's "Create a Rancher" is not offered for it.
  assert.match(tools, /\.filter\(\(r\) => r\.kind === 'instance' && r\.phase === 'ready' && r\.clusterId && r\.nodeIp\);/);
  assert.equal((read('rancher-master.ts').match(/is not a Rancher that Apps Plus made, up with a public node\./g) || []).length, 2);
  assert.match(read('components/CreateWorkspaceModal.vue'), /\{\{ made \}\} is starting\. It is on the Workspaces page; this stayed open so you can make another\./);
});

// ── P4: interrupt duty only where it does something ─────────────────────────────────────────

test('P4: the switch and its pill are drawn only while the SUSE lab connections are shown', () => {
  const shell = read('pages/DevShell.vue');
  const navSurface = read('hooks/nav-surface.mjs');

  assert.match(read('home/interrupt-duty.ts'), /export const DUTY_WHAT = 'Adds your team\\'s Jira bugs to Next up\.';/);
  assert.match(shell, /resolveWorkbenchMenu\(\{[\s\S]*?labShown:\s+this\.labShown,/);
  assert.match(navSurface, /id:\s+'interrupt-duty',\n\s+label:\s+'Interrupt duty',\n\s+kind:\s+'interrupt-duty',[\s\S]*?visible:\s+labShown,/);
  assert.match(shell, /<template v-else-if="entry\.kind === 'interrupt-duty'">\n\s+<UiSwitch\n\s+ref="dutySwitch"\n\s+:label="entry\.label"\n\s+:model-value="duty\.on"\n\s+:busy="duty\.saving"/);
  assert.doesNotMatch(shell, /dev-menu-duty-what/, 'helper line under Interrupt duty is trimmed');
  assert.match(shell, /<UiBarPill\n\s+v-if="duty\.on && labShown"/);
  // Read, never written: on load, each time the menu opens, and when the cluster's settings change.
  assert.match(shell, /readLab\(\) \{\n\s+suseLabShown\(\)\.then\(\(on\) => \{\n\s+this\.labShown = on;/);
  assert.match(shell, /this\.stopDuty = watchInterruptDuty\(\(\) => undefined\);\n\s+this\.readLab\(\);/);
  assert.match(shell, /menu\(open\) \{\n\s+if \(open\) \{\n\s+this\.readLab\(\);/);
  assert.match(shell, /'settings\.version'\(\) \{\n\s+this\.readLab\(\);/);
});

test('P4: the lab connections are shown on a Rancher that uses Jira, so the owner keeps the switch, and hidden on a new one', async() => {
  const { connectionSuseLabOn } = await import('../connections.mjs');

  assert.equal(connectionSuseLabOn('', ['github', 'jira']), true, 'Jira connected, the setting unset: shown');
  assert.equal(connectionSuseLabOn('', ['github']), false, 'a fresh install: hidden');
  assert.equal(connectionSuseLabOn('on', []), true);
  assert.equal(connectionSuseLabOn('off', ['jira']), false);
});
