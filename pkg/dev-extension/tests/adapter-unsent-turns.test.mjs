// What of a structured chat's state goes to each open page (provider-adapter.mjs unsentTurns): never the turns it has,
// and always what makes the page's chat the adapter's again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderAdapter, ProviderAdapterManager } from '../seed/agent/provider-adapter.mjs';

const wire = (value) => JSON.parse(JSON.stringify(value));

/** An open page: the turns of the last state that had any, or, for one that `joins`, those before and what came. */
function page(mgr, adapter, joins) {
  const sent = { turns: [], moved: false, joins };
  const open = { sent, turns: [], bytes: 0 };

  open.take = (msg) => {
    const got = wire(mgr.unsentTurns(msg, sent));

    open.bytes = JSON.stringify(got).length;
    open.got = got;
    if (got.state?.turns) {
      open.turns = [...open.turns.slice(0, got.state.turnsKept || 0), ...got.state.turns];
    } else if (got.kind === 'adapter_event' && /^(turn|tool)_/.test(got.event.type)) {
      open.turns = [...open.turns, 'drawn from an event'];
    }
  };
  adapter.on('state', (state) => open.take({ kind: 'adapter_state', id: 'c', state }));
  adapter.on('event', (event) => open.take({ kind: 'adapter_event', id: 'c', event }));

  return open;
}

const turn = (i, more = {}) => ({ id: `t-${ i }`, role: i % 2 ? 'assistant' : 'user', text: `turn ${ i }`, toolCalls: [{ rawOutput: 'x'.repeat(10_000) }], ...more });

for (const joins of [false, true]) {
  test(`a page that ${ joins ? 'joins turns' : 'has never heard of any of this' } has the adapter's turns after every state`, () => {
    const mgr = new ProviderAdapterManager();
    const adapter = new ProviderAdapter({ id: 'c', adapter: 'acp', turns: [] });
    const at = page(mgr, adapter, joins);
    const same = (why) => assert.deepEqual(at.turns, wire(adapter.state.turns), why);

    adapter.updateState({ turns: [] });
    same('a new chat');
    adapter.updateState({ turns: [turn(0), turn(1), turn(2), turn(3)] });
    same('a history');
    adapter.updateState({ phase: 'working' });
    same('a phase');
    assert.ok(at.bytes < 2_000, `${ at.bytes } bytes for a phase`);
    assert.equal(at.got.state.phase, 'working');
    adapter.state.turns[3].text += ' and more';
    adapter.emitEvent('turn_delta', { delta: ' and more' });
    adapter.updateState({ usage: { cost: 1 } });
    same('the last turn grew');
    assert.ok(joins ? at.bytes < 12_000 : at.bytes > 40_000, `${ at.bytes } bytes for a turn that grew`);
    adapter.emitEvent('tool_call', { turnId: 'nobody\'s' });
    adapter.updateState({ usage: { cost: 2 } });
    same('an event that changed the page and not the adapter');
    adapter.updateState({ turns: adapter.state.turns.slice(0, 2) });
    same('turns taken back');
    adapter.updateState({ turns: [turn(5), ...adapter.state.turns] });
    same('one before them all');
    adapter.updateState({ turns: [] });
    same('none left');
    adapter.updateState({ turns: [turn(6)] });
    at.sent.turns = [];
    adapter.updateState({ phase: 'idle' });
    assert.deepEqual([at.got.state.turns?.length, at.got.state.turnsKept], [1, undefined], 'all of them once its record is emptied');
  });
}

test('what is no state of turns goes as it is: an ack, a waking state', () => {
  const mgr = new ProviderAdapterManager();
  const sent = { turns: ['a'], moved: false };

  for (const msg of [{ kind: 'adapter_ack', cmd: 'warm', ok: true }, { kind: 'beat' }, { kind: 'adapter_state', id: 'c', state: { phase: 'gone', waking: true } }]) {
    assert.equal(mgr.unsentTurns(msg, sent), msg);
  }
  assert.deepEqual(sent.turns, ['a']);
});
