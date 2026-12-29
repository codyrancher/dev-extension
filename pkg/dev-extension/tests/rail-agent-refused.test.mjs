// A workspace's page while its person's agent is not theirs to open anymore (Q24): New conversation could only lead to
// dev-api's refusal, so none of its three places offers it, and an empty strip says why in the agent's own words. The
// rail's own conditions, read out of its template, over its own computed fields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse as parseSfc } from '@vue/compiler-sfc';
import { parse as parseTemplate } from '@vue/compiler-dom';

import { read } from './sfc-mount-rig.mjs';
import { agentStartBody, agentStartDownstream } from '../agent-start.mjs';
import { AGENT_GATE_SAID } from '../dev-api/agent-gate.mjs';

const RAIL = read('components/WorkspaceRail.vue');
const template = parseTemplate(parseSfc(RAIL).descriptor.template.content);

/** One member of the rail, as a function to call on a stand-in `this`. */
function member(name) {
  const head = new RegExp(`\\n    ${ name }\\([^)]*\\) \\{\\n`).exec(RAIL);

  assert.ok(head, name);
  const body = RAIL.slice(head.index + 5, RAIL.indexOf('\n    },\n', head.index) + 6);

  // eslint-disable-next-line no-new-func
  return new Function('agentStartBody', 'agentStartDownstream', `return ({ ${ body } }).${ name };`)(agentStartBody, agentStartDownstream);
}

const given = (node, names) => node.props?.find((p) => names.includes(p.name));
const condition = (node) => given(node, ['if', 'else-if'])?.exp?.content;

/** The elements `pick` finds, each with every `v-if` that has to hold for it to be drawn. */
function places(pick, node = template, over = []) {
  const found = [];
  let earlier = [];

  for (const child of node.children || []) {
    if (child.type !== 1) {
      continue;
    }
    const kind = given(child, ['if', 'else-if', 'else'])?.name;
    const own = condition(child);

    if (!kind || kind === 'if') {
      earlier = [];
    }
    const all = [...over, ...earlier.map((c) => `!(${ c })`), ...(own ? [`(${ own })`] : [])];

    if (own) {
      earlier.push(own);
    }
    if (pick(child)) {
      found.push(all);
    }
    found.push(...places(pick, child, all));
  }

  return found;
}

const byTestid = (id) => places((n) => n.props.some((p) => ['testid', 'data-testid'].includes(p.name) && p.value?.content === id));

/** A workspace's page, with what the rail works out from it. */
function rail(over = {}) {
  const page = {
    workspace:           { name: 'lte-issue-101' },
    status:              { stage: 'work' },
    railConversations:   [],
    closedConversations: [],
    conversationsRead:   'ok',
    isViewer:            false,
    agentNow:            { agent: { state: 'running' }, downstream: {}, now: Date.now(), pressed: '', preview: '' },
    ...over,
  };

  page.agentHere = member('agentHere').call(page);
  page.agentAway = member('agentAway').call(page);
  page.agentBodyOf = member('agentBodyOf');
  page.canStart = member('canStart').call(page);
  page.refusedBody = member('refusedBody').call(page);

  return page;
}

/** Whether any of `found` is drawn. A name the page has no value for counts as unset. */
const drawn = (found, page) => found.some((all) => all.every((c) => {
  // eslint-disable-next-line no-new-func
  return new Function('page', `with (page) { return (${ c }); }`)(new Proxy(page, { has: (_, key) => typeof key === 'string' && !(key in globalThis && !(key in page)), get: (t, key) => (key === Symbol.unscopables ? undefined : t[key]) }));
}));

const NEW = {
  'dev-conversation-new-phone': { narrow: true },
  'dev-conversation-new':       { narrow: false, railConversations: [{ id: 'c-1' }] },
  'dev-conversation-new-first': { narrow: false },
};
const refused = {
  agent: { state: 'refused', message: AGENT_GATE_SAID.no }, downstream: {}, now: Date.now(), pressed: '', preview: '',
};
/** The empty strip's body: the one drawn from `refusedBody`. */
const why = places((n) => n.tag === 'AgentStateBody' && n.props.some((p) => p.exp?.content === 'refusedBody' && p.name === 'bind'));
/** Its body while the agent is on its way, waits for room or didn't start: the one drawn from `agentAway`. */
const away = places((n) => n.tag === 'AgentStateBody' && n.props.some((p) => p.exp?.content === 'agentAway' && p.name === 'bind'));
const unread = byTestid('dev-conversations-again');

for (const [id, where] of Object.entries(NEW)) {
  test(`${ id }: offered while the agent is theirs, and not once it is refused, nor to a viewer`, () => {
    const place = byTestid(id);

    assert.equal(place.length, 1);
    for (const state of ['running', 'stopped', 'starting', 'failed', 'no-room']) {
      // In the empty strip itself the agent's own words stand while it isn't up; the strip's + and the phone's row stay.
      const said = id === 'dev-conversation-new-first' && ['starting', 'failed', 'no-room'].includes(state);

      assert.equal(drawn(place, rail({ ...where, agentNow: { ...refused, agent: { state } } })), !said, state);
    }
    assert.equal(drawn(place, rail({ ...where, agentNow: { ...refused, agent: null } })), true, 'unread');
    assert.equal(drawn(place, rail({ ...where, agentNow: refused })), false, 'refused');
    assert.equal(drawn(place, rail({ ...where, isViewer: true })), false, 'a viewer');
    // One closed from its tab leaves the empty strip its actions, to open it again, and New conversation is not one.
    const closed = { ...where, closedConversations: [{ id: 'c-9' }] };

    assert.equal(drawn(place, rail(closed)), true, 'with one closed');
    assert.equal(drawn(place, rail({ ...closed, agentNow: refused })), false, 'refused, with one closed');
    assert.equal(drawn(place, rail({ ...closed, isViewer: true })), false, 'a viewer, with one closed');
  });
}

test('an empty strip with nothing to press says why, on both sizes, in the agent\'s own words', () => {
  assert.equal(why.length, 2);
  for (const narrow of [true, false]) {
    const page = rail({ narrow, agentNow: refused });

    assert.equal(drawn(why, page), true);
    assert.equal(`${ page.refusedBody.title } ${ page.refusedBody.description }`, AGENT_GATE_SAID.no);
    assert.equal(page.refusedBody.action, null);
    for (const over of [{}, { agentNow: refused, isViewer: true }, { agentNow: refused, conversationsRead: 'failed' }, { agentNow: refused, conversationsRead: '' }]) {
      assert.equal(drawn(why, rail({ narrow, ...over })), false, JSON.stringify([narrow, Object.keys(over), over.conversationsRead]));
    }
  }
});

test('while the agent is not up its own words are drawn where the list would be, never that the list could not be read', () => {
  assert.equal(away.length, 2);
  assert.equal(unread.length, 2);
  const now = (agent, more = {}) => ({ ...refused, agent, ...more });

  for (const narrow of [true, false]) {
    for (const conversationsRead of ['', 'ok', 'failed']) {
      for (const [state, title] of [['starting', 'Starting your agent…'], ['no-room', 'Your agent is waiting for room on this Rancher.'], ['failed', 'Your agent didn\'t start'], ['restarting', 'Restarting your agent…']]) {
        const page = rail({ narrow, conversationsRead, agentNow: now({ state }) });

        assert.equal(page.agentAway.title, title);
        assert.equal(drawn(away, page), true, `${ state } ${ conversationsRead }`);
        assert.equal(drawn(unread, page), false, `${ state } ${ conversationsRead }`);
      }
      // At rest it is on its way from the press that starts it.
      assert.equal(rail({ narrow, conversationsRead, agentNow: now({ state: 'stopped' }, { pressing: 'start' }) }).agentAway.title, 'Starting your agent…');
      // Up, unread, a viewer's, or the original one, which is drawn as it was.
      for (const over of [{ agentNow: now({ state: 'running' }) }, { agentNow: now(null) }, { agentNow: now({ state: 'starting' }), isViewer: true }, { agentNow: now({ state: 'restarting', adopted: true }) }]) {
        const page = rail({ narrow, conversationsRead, ...over });

        assert.equal(drawn(away, page), false);
        assert.equal(drawn(unread, page), conversationsRead === 'failed');
      }
    }
  }
});

test('one closed from its tab can still be opened, which says why in its place', () => {
  const page = rail({ narrow: false, agentNow: refused, closedConversations: [{ id: 'c-1' }] });

  assert.equal(drawn(byTestid('dev-conversation-reopen'), page), true);
  assert.equal(drawn(why, page), false);
  assert.equal(page.agentBodyOf({ id: 'c-1' }).state, 'info');
});
