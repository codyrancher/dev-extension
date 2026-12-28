// The automation editor writes over what has the name, so what it opens with must be that automation: one that could not
// be read is not a blank form, a new one does not take a name in use, and its schedule stays in the zone it was set in.
import test from 'node:test';
import assert from 'node:assert/strict';

import * as scripts from '../automation-scripts.mjs';
import * as rules from '../dev-api/automation-rules.mjs';
import { EVENT_NAMES } from '../dev-api/automation-events.mjs';
import { WORKSPACE_COST_EVENT } from '../dev-api/workspace-cost-events.mjs';
import {
  Vue, compile, flush, mount, stub,
} from './sfc-mount-rig.mjs';

const UiEmptyState = {
  props: ['title'],
  render() {
    return Vue.h('div', [this.title, this.$slots.actions?.()]);
  },
};
const names = ['Box', 'Card', 'Divider', 'Grid', 'Page', 'Row', 'Section', 'Stack', 'StickyBar', 'UiButton', 'UiCheckbox', 'UiChip', 'UiCode', 'UiDot', 'UiIcon', 'UiLink', 'UiModal', 'UiSkeleton', 'UiSplitButton', 'UiText', 'UiTextarea', 'LabeledSelect', 'LabeledInput', 'ScriptEditor', 'EventOutcomes'];

async function editor(name, { getAgent, saveAgent = async() => {} }) {
  const pushed = [];
  const saved = [];
  const Page = compile('pages/AutomationEdit.vue', {
    AsyncButton:     stub('AsyncButton'),
    ...Object.fromEntries(names.map((n) => [n, stub(n)])),
    ...scripts, ...rules, PINNED_EVENT_NAMES: EVENT_NAMES, WORKSPACE_COST_EVENT,
    UiEmptyState,
    getAgent,
    NarrowMixin:  { data: () => ({ narrow: false }) },
    saveAgent:    async(def) => {
      saved.push(def);
      await saveAgent(def);
    },
    validName:       (n) => /^[a-z0-9-]+$/.test(n),
    cronValid:       () => true,
    CRON_PRESETS:    [],
    triggersOf:      (def) => def.triggers || [],
    compileFilter:   () => () => true,
    filterError:     () => '',
    PROMPT_KEYS:     [],
    devFetch:        async() => ({}),
    clusterBase:     () => '',
    readRegistrarDoc: async() => ({ workspaces: [] }),
    listSkills:      async() => ({ skills: [] }),
    readSkill:       async() => ({ content: '' }),
    recentEvents:    async() => ({ events: [] }),
    tryDefinition:   () => [],
    readTeam:        async() => [],
    readEventNames:  async() => ({}),
    DEV_PRODUCT:     'dev', BLANK_CLUSTER: '_', AGENTS_ROUTE: 'automations', DEV_API_IN_CLUSTER: 'http://dev-api',
  });
  let vm;
  const page = mount(() => Vue.h({
    ...Page,
    beforeCreate() {
      this.$route = { params: name ? { name } : {} };
      this.$router = { push: (to) => pushed.push(to.name) };
      vm = this;
    },
  }));

  await Page.fetch.call(vm);
  await flush();

  return {
    ...page, vm, saved, pushed, text: () => page.host.textContent.replace(/\s+/g, ' '),
  };
}

const stored = {
  name: 'morning', description: 'x', action: 'script', script: 'echo hi', tz: 'Pacific/Apia', triggers: [{ type: 'cron', cron: '0 9 * * *' }],
};

test('an automation that could not be read is not a blank form; Try again fills it', async() => {
  let read = async() => {
    throw new Error('503');
  };
  const page = await editor('morning', { getAgent: (n) => read(n) });

  assert.match(page.text(), /This automation could not be read\.Try again|This automation could not be read\. ?Try again/);
  assert.equal(page.host.querySelector('[data-stub=StickyBar]'), null, 'nothing to save');
  read = async() => stored;
  await page.vm.read();
  await flush();
  assert.equal(page.vm.def.script, 'echo hi');
  assert.ok(page.host.querySelector('[data-stub=StickyBar]'));
  page.unmount();
});

test('a name nobody has says so', async() => {
  const page = await editor('gone', { getAgent: async() => null });

  assert.match(page.text(), /There is no automation called gone\./);
  assert.equal(page.host.querySelector('[data-stub=StickyBar]'), null);
  page.unmount();
});

test('an edit keeps the schedule\'s own zone', async() => {
  const page = await editor('morning', { getAgent: async() => stored });

  await page.vm.save();
  assert.equal(page.saved[0].tz, 'Pacific/Apia');
  assert.deepEqual(page.pushed, ['automations']);
  page.unmount();
  // One saved before the zone was kept runs in UTC.
  const older = await editor('morning', { getAgent: async() => ({ ...stored, tz: undefined }) });

  await older.vm.save();
  assert.equal(older.saved[0].tz, 'UTC');
  older.unmount();
});

test('a new automation does not write over one that has its name, and a refused save is said by the button', async() => {
  const page = await editor('', { getAgent: async(n) => (n === 'morning' ? stored : null), saveAgent: async() => Promise.reject(new Error('no')) });

  Object.assign(page.vm.def, { name: 'morning', action: 'script', script: 'echo two' });
  await page.vm.save();
  await flush();
  assert.deepEqual(page.saved, []);
  assert.match(page.host.querySelector('[data-stub=StickyBar] [role=alert]').textContent, /Not saved: there is an automation called morning already\./);
  page.vm.def.name = 'evening';
  await page.vm.save();
  await flush();
  assert.equal(page.saved.length, 1);
  assert.match(page.host.querySelector('[data-stub=StickyBar] [role=alert]').textContent, /Not saved: no/);
  assert.deepEqual(page.pushed, []);
  page.unmount();
});

test('triggers the form has no place for are kept, said, and go with their kind', async() => {
  const triggers = [{ type: 'cron', cron: '0 9 * * *' }, { type: 'cron', cron: '0 17 * * *' }, { type: 'event', event: { source: 'github', names: ['pr.opened'] } }, { type: 'later-kind', x: 1 }];
  const page = await editor('morning', { getAgent: async() => ({ ...stored, triggers }) });

  assert.equal(page.vm.cron, '0 9 * * *', 'the first of a kind is the one shown');
  assert.match(page.text(), /It has 2 more triggers this form can't show\. Saving keeps them\./);
  await page.vm.save();
  assert.deepEqual(page.saved[0].triggers.filter((x) => x.type === 'cron').map((x) => x.cron), ['0 9 * * *', '0 17 * * *']);
  assert.ok(page.saved[0].triggers.some((x) => x.type === 'later-kind'));
  page.vm.on.cron = false;
  await flush();
  assert.match(page.text(), /It has one more trigger this form can't show\. Saving keeps it\./);
  await page.vm.save();
  assert.deepEqual(page.saved[1].triggers.map((x) => x.type), ['manual', 'event', 'later-kind']);
  page.unmount();
});
