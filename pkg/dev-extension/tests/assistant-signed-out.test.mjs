// The Assistant while Claude Code is signed out (the designer's R12): the first open asked for the sign-in and, under it,
// offered a whole composer with Ask, and prompts that start a conversation, none of which could start. Until the sign-in
// it is that line and its button. What the feed has to say stays, and what was typed or pressed before is there after it.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { compileTemplate, parse } from '@vue/compiler-sfc';

import {
  Vue, click, compile, flush, mount, read, stub,
} from './sfc-mount-rig.mjs';
import * as prompts from '../assistant-prompts.mjs';
import { SIGNIN_DRAWER } from '../agent-signin.mjs';

const { h } = Vue;
const button = stub('UiButton', { tag: 'button' });
const ui = Object.fromEntries(['Box', 'Row', 'Spacer', 'Stack', 'UiHeading', 'UiIconButton', 'UiMenuItem', 'UiSpinner', 'UiText', 'UiStatusLine', 'SetupAction'].map((name) => [name, stub(name)]));
const UiTextarea = {
  props: ['modelValue'], emits: ['update:modelValue'], render() { return h('textarea', { value: this.modelValue, onInput: (e) => this.$emit('update:modelValue', e.target.value) }); },
};

const live = Vue.reactive({ snapshot: null, view: '', counts: null, intent: '', opened: 0, wantsOptions: false });
const AssistantComposer = compile('components/assistant/AssistantComposer.vue', {
  ...ui, ...prompts, UiButton: button, UiChip: stub('UiChip', { tag: 'button' }), UiTextarea, isNarrow: () => false, readAsks: () => [], starAsk: () => [], forgetAsk: () => [], assistantLive: live,
});

/** AgentPanel's own Assistant tab, from its first line to its last starter. */
function tab() {
  const template = parse(read('components/AgentPanel.vue')).descriptor.template.content;
  const from = template.indexOf('<Box :shrink="false">', template.indexOf('data-testid="assistant-scroller"'));
  const { code, errors } = compileTemplate({
    source: template.slice(from, template.indexOf('        </Box>\n      </Tab>', from)), filename: 'AgentPanel.vue', id: 'assistant', compilerOptions: { mode: 'function' },
  });

  assert.ok(from > 0);
  assert.deepEqual(errors, []);

  // eslint-disable-next-line no-new-func
  return new Function('Vue', code)(Vue);
}

const FEED = { shown: [], sections: [], waiting: 0 };
let view = null;

afterEach(() => view?.unmount());

async function assistant(state) {
  Object.assign(live, { opened: 0, wantsOptions: false });
  const panel = Vue.reactive({
    signedOut: true, agentLine: null, feedView: FEED, pendingAsk: null, assistantBusy: false, assistantError: '', signIns: 0, ...state,
  });
  const Tab = {
    components: { ...ui, UiButton: button, UiLinkAction: button, AssistantComposer, AssistantFeed: { render: () => h('p', 'A review waits for you.') } },
    setup:      () => ({ ...Vue.toRefs(panel), assistantLive: live, signinCopy: SIGNIN_DRAWER, otherPrompts: ['Create a workspace'], AGENT_START_COMPOSER: 'Sends once it is up.', agentNow: {}, assistantFeed: {} }),
    methods:    Object.fromEntries(['askAssistant', 'openPending', 'agentPick', 'pickButton', 'actOn', 'dismissMessage', 'onPick', 'onOpenWorkspace', 'onAskAbout', 'onFollowup', 'onFeedMode', 'pickPrompt'].map((n) => [n, () => {}]).concat([['signIn', () => { panel.signIns += 1; }]])),
    data:       () => ({ automationsHref: '', freshKeys: [] }),
    render:     tab(),
  };

  view = mount(() => h(Tab));
  await flush();

  return panel;
}

const $ = (id) => view.host.querySelector(`[data-testid="${ id }"]`);
/** What a person can see: nothing inside an element that is not displayed. */
function seen(el = view.host) {
  return el.nodeType === 3 ? el.data : (el.style?.display === 'none' ? '' : [...el.childNodes].map(seen).join(' ')).replace(/\s+/g, ' ').trim();
}

test('signed out, a new person has one line and Sign in, and nothing that cannot start', async() => {
  const panel = await assistant();

  assert.equal(seen(), `${ SIGNIN_DRAWER.line } ${ SIGNIN_DRAWER.action }`);
  click($('agent-panel-signin-button'));
  assert.equal(panel.signIns, 1);
});

test('while the agent starts too, its line is over the sign-in, and no note of a box that is not there', async() => {
  await assistant({ agentLine: { state: 'starting', glyph: 'working', text: 'Starting your agent…', composer: true } });
  assert.equal(seen(), `Starting your agent… ${ SIGNIN_DRAWER.line } ${ SIGNIN_DRAWER.action }`);
});

test('what the feed has to say stays for somebody whose sign-in ran out', async() => {
  await assistant({ feedView: { ...FEED, shown: [{}] } });
  assert.equal(seen(), `${ SIGNIN_DRAWER.line } ${ SIGNIN_DRAWER.action } A review waits for you.`);
});

test('signed in, the rest comes with no reload, and words typed as the sign-in ran out are still there', async() => {
  const panel = await assistant({ signedOut: false });
  const box = () => view.host.querySelector('textarea');

  assert.match(seen(), /^Suggested work .* Create a workspace$/);
  assert.equal($('agent-panel-signin'), null);
  box().value = 'my own words';
  box().dispatchEvent(new window.Event('input'));
  panel.signedOut = true;
  await flush();
  assert.equal(seen(), `${ SIGNIN_DRAWER.line } ${ SIGNIN_DRAWER.action }`);
  panel.signedOut = false;
  await flush();
  assert.match(seen(), /^Suggested work .* Create a workspace$/);
  assert.equal(box().value, 'my own words');
});

test('Suggested work pressed while signed out: its options are open once signed in, over a feed too', async() => {
  const panel = await assistant({ feedView: { ...FEED, shown: [{}] } });

  Object.assign(live, { opened: 1, wantsOptions: true });
  await flush();
  assert.equal($('assistant-composer').style.display, 'none');
  panel.signedOut = false;
  await flush();
  assert.equal($('assistant-composer').style.display, '');
  assert.ok($('assistant-intents') || $('assistant-depths'), 'its options, and not the one line over a feed');
  assert.equal($('assistant-summary'), null);
});
