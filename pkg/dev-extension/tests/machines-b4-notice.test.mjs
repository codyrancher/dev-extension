// The shell's notice for the chats a machine removal could not end (M9, W6): what dev-api answered, as it said it, with
// one action, Try again, that ends them again and brings back only what is still left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, mount, flush, click, read, stub,
} from './sfc-mount-rig.mjs';
import {
  machineNotice, machineNoticeOf, showMachineNotice, closeMachineNotice, retryMachineNotice,
} from '../machine-notice.mjs';
import { machineNotEndedSaid } from '../machine-words.mjs';

const LEFT = { removed: true, notEnded: ['m-lab-1', 'm-lab-2'], said: '2 chats could not be ended.' };

/** An end that answers each id as `answers` says: true ends it, a status is thrown as agents-api's error would be. */
function ender(answers) {
  const asked = [];
  const end = async(id) => {
    asked.push(id);
    const answer = answers[id];

    if (answer !== true) {
      throw Object.assign(new Error('no'), { status: answer || 502 });
    }
  };

  return { asked, end };
}

test('what is said of the chats left: one, or how many', () => {
  assert.equal(machineNotEndedSaid(1), 'A chat could not be ended.');
  assert.equal(machineNotEndedSaid(2), '2 chats could not be ended.');
  assert.equal(machineNotEndedSaid(3), '3 chats could not be ended.');
});

test('a removal\'s answer is a notice only when it names a chat and says so; ids that are not strings are dropped', () => {
  assert.deepEqual(machineNoticeOf(LEFT), { said: '2 chats could not be ended.', notEnded: ['m-lab-1', 'm-lab-2'] });
  assert.equal(machineNoticeOf({ removed: true }), null, 'every chat ended');
  assert.equal(machineNoticeOf(null), null);
  assert.equal(machineNoticeOf({ notEnded: ['m-lab-1'] }), null, 'nothing said');
  assert.equal(machineNoticeOf({ notEnded: ['m-lab-1'], said: '  ' }), null, 'only space said');
  assert.equal(machineNoticeOf({ notEnded: [], said: 'A chat could not be ended.' }), null, 'nothing to act on');
  assert.equal(machineNoticeOf({ notEnded: 'm-lab-1', said: 'A chat could not be ended.' }), null, 'not a list');
  assert.deepEqual(machineNoticeOf({ notEnded: ['', 7, null, 'm-lab-1'], said: ' A chat could not be ended. ' }), { said: 'A chat could not be ended.', notEnded: ['m-lab-1'] });
});

test('showing one puts it up with a new id each time, and says whether it did; closing takes it down', (t) => {
  t.after(closeMachineNotice);
  closeMachineNotice();
  assert.equal(showMachineNotice({ removed: true }), false);
  assert.equal(machineNotice.toast, null);
  assert.equal(showMachineNotice(LEFT), true);
  const first = machineNotice.toast;

  assert.deepEqual([first.said, first.notEnded], ['2 chats could not be ended.', ['m-lab-1', 'm-lab-2']]);
  showMachineNotice({ notEnded: ['m-box-1'], said: 'A chat could not be ended.' });
  assert.ok(machineNotice.toast.id > first.id, 'a newer one is drawn afresh');
  assert.deepEqual(machineNotice.toast.notEnded, ['m-box-1'], 'one at a time: the newer replaces it');
  assert.equal(showMachineNotice({ removed: true }), false);
  assert.deepEqual(machineNotice.toast.notEnded, ['m-box-1'], 'a removal that ended everything leaves the one up');
  closeMachineNotice();
  assert.equal(machineNotice.toast, null);
});

test('Try again that ends every chat leaves no notice; one already gone (404) has ended', async(t) => {
  t.after(closeMachineNotice);
  showMachineNotice(LEFT);
  const { asked, end } = ender({ 'm-lab-1': true, 'm-lab-2': 404 });

  await retryMachineNotice(end);
  assert.deepEqual(asked, ['m-lab-1', 'm-lab-2'], 'each chat ended again');
  assert.equal(machineNotice.toast, null);
});

test('Try again that ends some brings the notice back with only the rest, said of them', async(t) => {
  t.after(closeMachineNotice);
  showMachineNotice({ notEnded: ['m-lab-1', 'm-lab-2', 'm-lab-3'], said: '3 chats could not be ended.' });
  const before = machineNotice.toast.id;
  const { end } = ender({ 'm-lab-2': true });

  await retryMachineNotice(end);
  assert.deepEqual([machineNotice.toast.said, machineNotice.toast.notEnded], ['2 chats could not be ended.', ['m-lab-1', 'm-lab-3']]);
  assert.ok(machineNotice.toast.id > before, 'drawn afresh, so it is announced again');
  const { end: one } = ender({ 'm-lab-1': true });

  await retryMachineNotice(one);
  assert.deepEqual([machineNotice.toast.said, machineNotice.toast.notEnded], ['A chat could not be ended.', ['m-lab-3']]);
});

test('Try again goes while it works, so a second press tries nothing twice; an end that throws at once is one left', async(t) => {
  t.after(closeMachineNotice);
  showMachineNotice({ notEnded: ['m-lab-1', 'm-lab-2'], said: '2 chats could not be ended.' });
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const asked = [];
  const retrying = retryMachineNotice((id) => {
    asked.push(id);
    if (id === 'm-lab-2') {
      throw new Error('not a conversation id');
    }

    return held;
  });

  assert.equal(machineNotice.toast, null, 'gone while it works');
  await retryMachineNotice(() => asked.push('again'));
  assert.deepEqual(asked, ['m-lab-1', 'm-lab-2'], 'a second press with nothing up ends nothing');
  release();
  await retrying;
  assert.deepEqual(machineNotice.toast.notEnded, ['m-lab-2']);
});

test('a removal that left chats while Try again worked is kept beside what is still left', async(t) => {
  t.after(closeMachineNotice);
  showMachineNotice({ notEnded: ['m-lab-1'], said: 'A chat could not be ended.' });
  let fail;
  const held = new Promise((resolve, reject) => {
    fail = reject;
  });
  const retrying = retryMachineNotice(() => held);

  showMachineNotice({ notEnded: ['m-box-1', 'm-lab-1'], said: '2 chats could not be ended.' });
  fail(Object.assign(new Error('no'), { status: 502 }));
  await retrying;
  assert.deepEqual([machineNotice.toast.said, machineNotice.toast.notEnded], ['2 chats could not be ended.', ['m-box-1', 'm-lab-1']], 'each once');
  closeMachineNotice();
  showMachineNotice({ notEnded: ['m-lab-1'], said: 'A chat could not be ended.' });
  const ended = retryMachineNotice(async() => {});

  showMachineNotice({ notEnded: ['m-box-1'], said: 'A chat could not be ended.' });
  await ended;
  assert.deepEqual(machineNotice.toast.notEnded, ['m-box-1'], 'one that ended leaves the newer as it was');
});

function notice() {
  const ended = [];
  const Notice = compile('components/machines/MachineNotice.vue', {
    Row:           stub('Row'),
    UiButton:      stub('UiButton', { tag: 'button' }),
    UiIconButton:  stub('UiIconButton', { tag: 'button' }),
    UiToast:       stub('UiToast', { slots: ['action'] }),
    machineNotice,
    closeMachineNotice,
    retryMachineNotice,
    endAgentSession: async(id) => {
      ended.push(id);
    },
  });
  const view = mount(() => Vue.h(Notice));
  const toast = () => view.host.querySelector('[data-testid="dev-machine-notice"]');

  return { ...view, ended, toast };
}

test('the shell\'s notice: dev-api\'s words, Try again and a close, staying until one is pressed', async(t) => {
  const n = notice();

  t.after(() => {
    n.unmount();
    closeMachineNotice();
  });
  closeMachineNotice();
  await flush();
  assert.equal(n.toast(), null, 'nothing up, nothing drawn');
  showMachineNotice({ notEnded: ['m-lab-1'], said: 'A chat could not be ended.' });
  await flush();
  assert.equal(n.toast().getAttribute('duration'), '0', 'it stays');
  assert.match(n.toast().textContent, /A chat could not be ended\./);
  const retry = n.host.querySelector('[data-testid="dev-machine-notice-retry"]');

  assert.equal(retry.textContent.trim(), 'Try again');
  assert.equal(n.host.querySelector('[data-testid="dev-machine-notice-close"]').getAttribute('aria-label'), 'Dismiss');
  assert.equal(n.toast().textContent.replace(/\s+/g, ' ').trim(), 'Try again A chat could not be ended.', 'no words of its own but the action');
  click(retry);
  await flush(8);
  assert.deepEqual(n.ended, ['m-lab-1'], 'Try again ends it through the page\'s end');
  assert.equal(n.toast(), null, 'and it goes');

  showMachineNotice({ notEnded: ['m-lab-2'], said: 'A chat could not be ended.' });
  await flush();
  click(n.host.querySelector('[data-testid="dev-machine-notice-close"]'));
  await flush();
  assert.equal(n.toast(), null, 'the close takes it down');
  showMachineNotice({ notEnded: ['m-lab-3'], said: 'A chat could not be ended.' });
  await flush();
  n.toast().dispatchEvent(new window.CustomEvent('close'));
  await flush();
  assert.equal(n.toast(), null, 'and so does the toast\'s own close, when another toast takes its place');
  assert.deepEqual(n.ended, ['m-lab-1'], 'neither ends anything');
});

test('DevShell draws the notice once, beside the hooks toast, so it outlives the page that removed', () => {
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /^import MachineNotice from '\.\.\/components\/machines\/MachineNotice\.vue';$/m);
  assert.match(shell, /components: \{[\s\S]*?\bMachineNotice\b[\s\S]*?\}/);
  assert.equal(shell.match(/<MachineNotice \/>/g)?.length, 1);
  assert.match(shell, /data-testid="dev-hooks-toast"[\s\S]{0,200}<\/UiToast>\s*<!--[^>]*-->\s*<MachineNotice \/>/);
});

test('the pages hand the answer up and draw no notice of their own', () => {
  for (const file of ['components/machines/RemoveMachine.vue', 'pages/WorkspacesPage.vue']) {
    const source = read(file);

    assert.match(source, /import \{ showMachineNotice \} from '\.\.\/(\.\.\/)?machine-notice\.mjs';/, file);
    assert.ok(!/<UiToast/.test(source), `${ file } draws no toast`);
  }
});
