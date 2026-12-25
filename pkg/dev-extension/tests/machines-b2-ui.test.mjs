// Machines P1, step B2, the page's side (designs/machines/screens-s1.md): one set of words for a machine's state, the
// footer's rows, the machine card and sheet, Add a machine, the confirmations, and the Workspaces page's machine rows
// and Create workspace caret. Each component is its own SFC, compiled and mounted in jsdom with its imports handed in.
// Criteria: M3, M9, M12, M-P1, M-P5, W5, W6.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, mount, flush, click, key, read, stub,
} from './sfc-mount-rig.mjs';
import * as words from '../machine-words.mjs';
import * as ssh from '../ssh-command.mjs';
import { machinePathKept } from '../machine-paths.mjs';
import { footerStatus, machineRow } from '../footer-status.mjs';
import { CREATE_WORKSPACE_PROMPT, makePrompt } from '../make-prompts.mjs';
import * as workspaceFilter from '../workspace-filter.mjs';
import * as inventory from '../workspace-inventory.mjs';
import { meRecordKeeps } from '../me-record.mjs';
import { workspaceCostIn } from '../conversation-cost.mjs';
import { stopQuestion } from '../conversation-close.mjs';
import { ROLES, roleOf } from '../workspace-roles.mjs';
import { ago } from '../chat-state.mjs';
import { FIRST_RUN_EMPTY } from '../first-run-copy.mjs';
import { attentionRank } from '../stage-derive.mjs';
import { machineConversationRoute } from './machines-b-rig.mjs';
import { machineNotice, showMachineNotice, closeMachineNotice } from '../machine-notice.mjs';

const FP = 'SHA256:9fK2bQ7nT0yLmZpW4sXa71mZcVq1Wq1c';
const FP2 = 'SHA256:Xa71mZbQ7nT0yLpQ0eW4sXcVq1pQ0e';
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample workbench-k3x9q2m7ab';

/** A machine as GET /me/machines answers it; neutral names throughout. */
const machine = (extra = {}) => ({
  id:         'k3x9q2m7ab',
  name:       'home',
  host:       'home.invalid',
  port:       22,
  user:       'dev',
  signIn:     'key',
  publicKey:  KEY,
  pinned:     { type: 'ssh-ed25519', fingerprint: FP },
  state:      'connected',
  detail:     {},
  tools:      { tmux: '3.3a', claude: '2.1.4', agy: false },
  made:       '2026-12-20T10:00:00.000Z',
  workspaces: [{ name: 'home-server', folder: '/home/dev/home-server', made: '2026-12-20T11:00:00.000Z', url: '/dashboard/dev/c/_/machine-workspaces/home-server' }],
  ...extra,
});

// ── The words (section 1) ─────────────────────────────────────────────────────────────────────────────────────────

test('each state has one level, one token for its disc and its word, its row word, its detail and what the item says', () => {
  const row = (m) => {
    const s = words.machineStatus(m);

    return [s.level, s.tone, s.glyph, s.word, s.detail, s.says];
  };

  assert.deepEqual(row(machine({ state: 'new' })), ['low', 'attention', 'dot', 'Not set up', '', 'home is not set up']);
  assert.deepEqual(row(machine({ state: 'connecting' })), ['working', 'waiting', 'spinner', 'Connecting', '', 'Connecting to home']);
  assert.deepEqual(row(machine()), ['up', 'done', 'dot', '', '', ''], 'connected has no word: its soft green disc says it');
  assert.deepEqual(row(machine({ state: 'key-refused' })), ['problem', 'error', 'dot', 'Key refused', '', 'home refused the key']);
  assert.deepEqual(row(machine({ state: 'password-refused' })), ['problem', 'error', 'dot', 'Password refused', '', 'home refused the password']);
  assert.deepEqual(row(machine({ state: 'password-refused', detail: { prompt: 'Verification code:' } })),
    ['problem', 'error', 'dot', 'Asks for more than a password', 'It asked "Verification code:"', 'home asks for more than a password']);
  assert.deepEqual(row(machine({ state: 'host-key-changed' })), ['problem', 'error', 'dot', 'Host key changed', '', 'home\'s host key changed']);
  assert.deepEqual(row(machine({ state: 'unreachable', detail: { why: 'timeout' } })), ['low', 'attention', 'dot', 'Not answering', 'Timed out', 'home is not answering']);
  assert.equal(words.machineStatus(machine({ state: 'unreachable', detail: { why: 'name' } })).detail, 'Name not found');
  assert.equal(words.machineStatus(machine({ state: 'unreachable', detail: { why: 'refused' } })).detail, 'Connection refused');
  assert.equal(words.machineStatus(machine({ state: 'unreachable', detail: { why: 'other' } })).detail, '', 'a reason it does not know is not guessed at');
  assert.deepEqual(row(machine({ state: 'sleeping' })).slice(0, 2), ['unknown', 'muted'], 'a newer dev-api\'s state is said as nothing');
  // The prompt as the machine sent it, cut at 60.
  const long = 'x'.repeat(80);

  assert.equal(words.machinePrompt(machine({ state: 'password-refused', detail: { prompt: long } })), `${ 'x'.repeat(59) }…`);
  assert.equal(words.machinePrompt(machine({ state: 'password-refused', detail: { prompt: 'x'.repeat(60) } })), 'x'.repeat(60), 'sixty is not cut');
  assert.equal(words.machinePrompt(machine({ state: 'key-refused', detail: { prompt: 'Code:' } })), '', 'a prompt only matters to a password refused');
  assert.equal(words.machinePrompt(machine({ state: 'password-refused', detail: { prompt: '  Verification\n code:  ' } })), 'Verification code:');
});

test('a row\'s accessible name, the card\'s state lines and the unreachable sentence', () => {
  assert.equal(words.machineLabel(machine({ state: 'key-refused' })), 'home, key refused');
  assert.equal(words.machineLabel(machine({ state: 'unreachable', detail: { why: 'timeout' } })), 'home, not answering, timed out');
  assert.equal(words.machineLabel(machine()), 'home', 'connected: the name alone');
  assert.deepEqual(words.machineStateLines(machine()).lines, [], 'nothing to say when connected');
  assert.deepEqual(words.machineStateLines(machine({ state: 'new' })).lines, ['Not set up yet.']);
  assert.equal(words.machineStateLines(machine({ state: 'connecting' })).spinner, true);
  assert.deepEqual(words.machineStateLines(machine({ state: 'key-refused' })), { tone: 'error', lines: ['home refused the key.'] });
  assert.deepEqual(words.machineStateLines(machine({ state: 'password-refused' })).lines, ['home refused the password.']);
  // M-P4: a refusal while signed-in masters still serve their tabs says so, and only then.
  const open = { open: true };

  assert.deepEqual(words.machineStateLines(machine({ state: 'key-refused', detail: open })), { tone: 'error', lines: ['home refused the key.', 'What is open keeps working.'] });
  assert.deepEqual(words.machineStateLines(machine({ state: 'password-refused', detail: { methods: 'password', open: true } })).lines,
    ['home refused the password.', 'What is open keeps working.']);
  assert.deepEqual(words.machineStateLines(machine({ state: 'password-refused', detail: { open: false } })).lines, ['home refused the password.']);
  assert.deepEqual(words.machineStateLines(machine({ state: 'password-refused', detail: { prompt: 'Verification code:', open: true } })).lines,
    ['home asked "Verification code:", which is not a password.', 'Workbench can sign in with a password or a key only.'], 'a prompt says what it asked');
  assert.deepEqual(words.machineStateLines(machine({ state: 'host-key-changed', detail: { ...open, offered: FP2 } })).lines, ['home\'s host key changed.', 'Trust the new one only if you changed it yourself.']);
  assert.deepEqual(words.machineStateLines(machine({ state: 'host-key-changed', detail: open })).lines, ['home\'s host key changed.', 'Check again to read the key it offers now.'], 'a new key not read yet');
  assert.deepEqual([words.machineNewKeyUnread(machine({ state: 'host-key-changed' })), words.machineNewKeyUnread(machine({ state: 'host-key-changed', detail: { offered: FP2 } })), words.machineNewKeyUnread(machine({ state: 'unreachable' }))], [true, false, false]);
  assert.equal(words.machineKeyUnreadSaid(machine()), 'home\'s new key has not been read yet. Check again first.');
  assert.equal(words.MACHINE_KEY_NOT_READ, 'Not read yet');
  assert.deepEqual(words.machineStateLines(machine({ state: 'unreachable', detail: { why: 'timeout', open: true } })).lines, ['No answer from home.invalid: timed out.', 'Workbench keeps trying.']);
  assert.deepEqual(words.machineStateLines(machine({ state: 'connected', detail: open })).lines, [], 'connected says nothing');
  assert.deepEqual(words.machineStateLines(machine({ state: 'key-refused', detail: undefined })).lines, ['home refused the key.'], 'no detail at all');
  assert.deepEqual(words.machineStateLines(machine({ state: 'unreachable', detail: { why: 'timeout' } })), { tone: 'attention', lines: ['No answer from home.invalid: timed out.', 'Workbench keeps trying.'] });
  assert.equal(words.machineUnreachableSentence(machine({ detail: { why: 'name' } })), 'home.invalid was not found.');
  assert.equal(words.machineUnreachableSentence(machine({ port: 2222, detail: { why: 'refused' } })), 'home.invalid refused the connection on port 2222.');
  assert.equal(words.machineUnreachableSentence(machine({ detail: {} })), 'No answer from home.invalid.');
});

test('C3: a machine chat whose CLI is not signed in on the machine says which, where, how, and that a send goes through after', () => {
  assert.deepEqual(words.machineSignedOutWords(machine(), 'claude'), {
    text: 'Claude Code isn\'t signed in on home: in a terminal there, run claude and sign in with /login, then send again.', button: 'Open a terminal',
  });
  assert.deepEqual(words.machineSignedOutWords(machine({ name: 'lab' }), 'agy'), {
    text: 'Antigravity isn\'t signed in on lab: in a terminal there, run agy and sign in, then send again.', button: 'Open a terminal',
  });
  for (const cli of ['tmux', '', undefined, 'toString', '__proto__']) {
    assert.equal(words.machineSignedOutWords(machine(), cli), null, `no words for ${ cli }`);
  }
});

test('where it is, its sign-in, its key and tools, and its folders with ~ for the home', () => {
  assert.equal(words.machineWhere(machine()), 'dev@home.invalid');
  assert.equal(words.machineWhere(machine({ port: 2222 })), 'dev@home.invalid:2222', 'the port only when it is not 22');
  assert.equal(words.machineFingerprintShort(FP), 'SHA256:9fK2…Wq1c');
  assert.equal(words.machineFingerprintShort('SHA256:short'), 'SHA256:short', 'a short one is whole');
  assert.equal(words.machineKeyComment(machine()), 'workbench-k3x9q2m7ab');
  assert.equal(words.machineKeyComment(machine({ publicKey: undefined })), '');
  assert.equal(words.machineSignInWords(machine()), 'a key');
  assert.equal(words.machineSignInWords(machine({ signIn: 'password', publicKey: undefined })), 'a password');
  assert.equal(words.machineSignInWords(machine({ signIn: 'password' })), 'a password (home does not take keys)', 'a key line kept on a password machine was refused');
  assert.deepEqual(words.machineToolRows(machine().tools), [{ k: 'tmux', v: '3.3a' }, { k: 'Claude Code', v: '2.1.4' }, { k: 'Antigravity', v: 'Not found' }]);
  assert.deepEqual(words.machineToolRows({ tmux: false }, { explainTmux: true }), [{ k: 'tmux', v: 'Not found: a terminal ends if the connection drops.' }]);
  assert.deepEqual(words.machineToolRows({ tmux: null, claude: '', agy: undefined }), [], 'nothing before the first check');
  assert.deepEqual(words.machineToolRows({ claude: 'found' }), [{ k: 'Claude Code', v: 'Installed, but it does not run' }]);
  // What the probes print: the tool's name around the version, beside a label that already says it (B6).
  assert.deepEqual(words.machineToolRows({ tmux: 'tmux 3.3a', claude: '2.1.353 (Claude Code)', agy: '1.6.1' }), [
    { k: 'tmux', v: '3.3a' }, { k: 'Claude Code', v: '2.1.353' }, { k: 'Antigravity', v: '1.6.1' },
  ]);
  for (const [out, version] of [['tmux next-3.4', '3.4'], ['tmux 3.3', '3.3'], ['claude 10.20.30b extra', '10.20.30b'], ['v1.2', '1.2'], ['tmux master', 'tmux master'], ['tmux 3', 'tmux 3'], ['', '']]) {
    assert.equal(words.machineToolVersion(out), version, out);
  }
  assert.deepEqual(words.machineKeyKind('ssh-ed25519'), { shown: 'ED25519', file: 'ed25519' });
  assert.deepEqual(words.machineKeyKind('ecdsa-sha2-nistp256'), { shown: 'ECDSA', file: 'ecdsa' });
  assert.deepEqual(words.machineKeyKind('ssh-rsa'), { shown: 'RSA', file: 'rsa' });
  assert.equal(words.machineKeyKind('ssh-$(x)').file, 'ed25519', 'a type that is no file name names none');
  assert.equal(words.machineFolderShown('/home/dev/home-server', machine()), '~/home-server');
  assert.equal(words.machineFolderShown('/home/dev', machine()), '~');
  assert.equal(words.machineFolderShown('/Users/dev/app', machine()), '~/app');
  assert.equal(words.machineFolderShown('/root/app', machine({ user: 'root' })), '~/app');
  assert.equal(words.machineFolderShown('/home/devops/app', machine()), '/home/devops/app', 'another user\'s home is shown whole');
  assert.equal(words.machineFolderShown('/srv/app', machine()), '/srv/app');
  for (const [folder, user, shown] of [
    ['/c/Users/dev/site', 'dev', '~\\site'], ['/c/Users/dev', 'corp\\Dev', '~'], ['/c/users/DEV/site', 'dev@corp.example', '~\\site'], ['/c/Users/devops', 'dev', 'C:\\Users\\devops'], ['/d', 'dev', 'D:\\'], ['/', 'dev', '\\'],
  ]) {
    assert.equal(words.machineFolderShown(folder, machine({ os: 'windows', user })), shown, folder);
  }
});

test('the card\'s one split button in each state: its face, whether only the face waits, and its caret (section 3)', () => {
  const at = (m, opts) => {
    const a = words.machineActions(m, opts);

    return [a.face.id, a.face.label, !!a.faceDisabled, a.faceTitle || '', a.caret.map((r) => r.id)];
  };

  assert.deepEqual(at(machine({ state: 'new', pinned: null })), ['finish', 'Finish adding', false, '', ['remove']], 'not pinned: nothing to check yet');
  assert.deepEqual(at(machine({ state: 'new' })), ['finish', 'Finish adding', false, '', ['check', 'remove']], 'pinned (N2): Check signs in as it stands');
  assert.deepEqual(at(machine({ state: 'connecting' })), ['open-folder', 'Create workspace', true, 'Waits until home is connected', ['remove']]);
  assert.deepEqual(at(machine()), ['open-folder', 'Create workspace', false, '', ['check', 'copy-key', 'divider', 'remove']], 'a key machine copies its line');
  assert.deepEqual(at(machine({ signIn: 'password' })).at(-1), ['check', 'use-key', 'divider', 'remove'], 'a password machine can move to a key');
  assert.deepEqual(at(machine({ state: 'key-refused' })), ['check', 'Check again', false, '', ['remove']]);
  assert.deepEqual(at(machine({ state: 'password-refused' })), ['password', 'Enter the new password', false, '', ['check', 'remove']]);
  assert.deepEqual(at(machine({ state: 'password-refused' }), { sheet: true }), ['save', 'Check and save', false, '', ['check', 'remove']], 'the sheet takes it');
  assert.deepEqual(at(machine({ state: 'password-refused', detail: { prompt: 'Code:' } })), ['check', 'Check again', false, '', ['remove']]);
  assert.deepEqual(at(machine({ state: 'host-key-changed', detail: { offered: FP2 } })), ['compare', 'Compare the keys', false, '', ['remove']], 'the card opens the sheet');
  assert.deepEqual(at(machine({ state: 'host-key-changed', detail: { offered: FP2 } }), { sheet: true }), ['trust', 'Trust the new key…', false, '', ['remove']], 'the only way to the question');
  assert.deepEqual(at(machine({ state: 'host-key-changed' }), { sheet: true }), ['check', 'Check again', false, '', ['remove']], 'a key not read yet: a check reads it, and Trust is not offered');
  assert.deepEqual(at(machine({ state: 'host-key-changed' })), ['check', 'Check again', false, '', ['remove']], 'nor Compare on the card');
  assert.deepEqual(at(machine({ state: 'unreachable' })), ['check', 'Check again', false, '', ['remove']]);
  const remove = words.machineActions(machine()).caret.at(-1);

  assert.deepEqual([remove.label, remove.danger], ['Remove home…', true]);
});

test('the confirmations say what goes and what stays (section 6, M9, W6)', () => {
  const two = words.machineRemoveQuestion(machine({ workspaces: [{ name: 'home-server' }, { name: 'dashboard' }] }));

  assert.deepEqual([two.title, two.confirmLabel, two.danger], ['Remove home?', 'Remove', true]);
  assert.equal(two.message, 'Its workspaces go too: home-server and dashboard. Their terminals and chats stop. The folders and files on home stay as they are.');
  assert.equal(two.note, 'Workbench does not edit authorized_keys. Remove the line that ends in workbench-k3x9q2m7ab from ~/.ssh/authorized_keys on home yourself.');
  assert.equal(words.machineRemoveQuestion(machine({ workspaces: [] })).message, 'Its terminals and chats stop. Nothing on home is deleted.');
  assert.equal(words.machineRemoveQuestion(machine({ publicKey: undefined })).note, '', 'no line to name on a machine with none');
  const five = words.machineRemoveQuestion(machine({ workspaces: ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name })) }));

  assert.match(five.message, /^Its workspaces go too: a, b, c and 2 more\./, 'more than three: the first three, then how many more');
  assert.match(words.machineRemoveQuestion(machine({ workspaces: ['a', 'b', 'c'].map((name) => ({ name })) })).message, /: a, b and c\./);
  assert.match(words.machineRemoveQuestion(machine({ workspaces: [{ name: 'a' }] })).message, /^Its workspaces go too: a\./);
  const one = words.machineWorkspaceRemoveQuestion({ name: 'home-server', folder: '/home/dev/home-server' }, machine());

  assert.deepEqual(one, {
    title: 'Remove the workspace home-server?', message: 'Its terminals and chats stop. home, the folder ~/home-server and its files stay as they are.', whole: ['home'], confirmLabel: 'Remove', danger: true,
  });
  assert.deepEqual(two.whole, ['home', 'workbench-k3x9q2m7ab', 'home-server', 'dashboard'], 'names drawn unbroken');
  const trust = words.machineTrustQuestion(machine({ state: 'host-key-changed', detail: { offered: FP2 } }));

  assert.equal(trust.title, 'Trust home\'s new host key?');
  assert.equal(trust.message, 'Trust it only if you changed home\'s host key yourself, for example by reinstalling it. Otherwise another computer may be answering as home.', 'two sentences; the sheet shows the keys');
  assert.deepEqual([trust.confirmLabel, trust.danger, trust.whole], ['Trust the new key', true, ['home']]);
  const useKey = words.machineUseKeyQuestion(machine({ signIn: 'password' }));

  assert.deepEqual([useKey.title, useKey.confirmLabel, useKey.danger, useKey.whole], ['Sign in to home with a key?', 'Use a key', undefined, ['dev', 'home']]);
  assert.equal(useKey.message, 'Workbench adds one line to ~/.ssh/authorized_keys for dev on home, then tries the key. If home takes it, it signs in with the key from now on and no longer needs the password.');
  assert.deepEqual(words.machineUseKeyResult(machine(), true), { tone: 'done', text: 'home now signs in with a key.' });
  const pc = machine({ os: 'windows', signIn: 'password' });

  assert.match(words.machineUseKeyQuestion(pc).message, /^Workbench adds one line to authorized_keys for dev on home,/);
  assert.match(words.machineRemoveQuestion(pc).note, /ends in workbench-k3x9q2m7ab from it on home yourself\.$/);
  assert.match(words.machineKeyPlace(pc), /administrators_authorized_keys, or to \.ssh\\authorized_keys in their home if they are not an administrator there$/);
  assert.deepEqual(words.machineToolRows(pc.tools, { os: 'windows' }), []);
  assert.deepEqual(words.machineUseKeyResult(machine(), false), {
    tone: 'attention', text: 'home does not take keys, so it still signs in with the password. The line Workbench added ends in workbench-k3x9q2m7ab. You can remove it.',
  });
});

test('a machine workspace\'s State column: Connected plainly, Connecting muted, a problem in its token, Removing in red', () => {
  assert.deepEqual(words.machineWorkspaceState(machine()), { word: 'Connected', tone: 'default', title: '' });
  assert.deepEqual(words.machineWorkspaceState(machine({ state: 'connecting' })).tone, 'muted');
  assert.deepEqual(words.machineWorkspaceState(machine({ state: 'password-refused' })), { word: 'Password refused', tone: 'error', title: 'home refused the password.' });
  assert.deepEqual(words.machineWorkspaceState(machine({ state: 'unreachable', detail: { why: 'timeout' } })), { word: 'Not answering', tone: 'attention', title: 'No answer from home.invalid: timed out.' }, 'the title gives the detail');
  assert.deepEqual(words.machineWorkspaceState(machine(), { removing: true }), { word: 'Removing', tone: 'error', title: '' });
});

// ── The footer's rows (section 2) ─────────────────────────────────────────────────────────────────────────────────

test('machines are rows after the Ranchers, in the item\'s worst level, with their problems in its key', () => {
  const ranchers = [{
    id: 'host', name: 'This Rancher', kind: 'host', phase: 'host', step: 3, url: 'https://rancher.example.test', room: { health: 'ok', tight: [], issues: [] },
  }];
  const status = footerStatus({ ranchers, machines: [machine(), machine({ id: 'lab0000001', name: 'lab', state: 'password-refused' })] });

  assert.deepEqual(status.rows.map((r) => [r.kind, r.label]), [['rancher', 'This Rancher'], ['machine', 'home'], ['machine', 'lab, password refused']]);
  assert.deepEqual([status.state, status.words, status.label], ['problem', 'lab refused the password', 'Ranchers and machines: lab refused the password']);
  assert.equal(status.problemKey, 'machine:lab0000001:password-refused', 'a machine\'s problem by its id and state');
  assert.equal(footerStatus({ ranchers, admin: true, machines: [machine()] }).group, 'Ranchers, machines and the shared browser');
  // `need a look` when a machine is among the low ones; `low on room` when all of them are Ranchers.
  const low = footerStatus({
    ranchers: [...ranchers, {
      id: 'local/alpha', name: 'alpha', kind: 'instance', phase: 'ready', step: 3, url: 'https://alpha.example.test', clusterId: 'c-alpha', room: { health: 'warn', tight: [{ what: 'disk', free: '3 GiB', health: 'warn' }], issues: [] },
    }],
    machines: [machine({ state: 'unreachable', detail: { why: 'timeout' } })],
  });

  assert.equal(low.words, '2 need a look');
  assert.equal(footerStatus({ ranchers, machines: [machine({ state: 'new' })] }).words, 'home is not set up');
  assert.equal(footerStatus({ ranchers, machines: [machine({ state: 'connecting' })] }).words, 'Connecting to home');
  assert.equal(machineRow(machine({ state: 'host-key-changed' })).code, 'host-key-changed');
  assert.equal(machineRow(machine({ state: 'unreachable' })).code, '', 'a low one is no problem to pulse for');
  assert.equal(machineRow(machine()).id, 'machine:k3x9q2m7ab');
});

test('a machine workspace is a row of Mine: its machine and folder, the machine\'s state, and Remove in its caret', () => {
  const rows = inventory.machineWorkspaceRows([machine(), machine({ id: 'lab0000001', name: 'lab', state: 'password-refused', workspaces: [{ name: 'dashboard', folder: '/srv/dashboard', made: '' }] })]);

  assert.deepEqual(rows.map((r) => [r.key, r.where, r.runLabel, r.runTone, r.tone, r.group, r.actions.map((a) => a.id)]), [
    ['machine:home-server', 'home · ~/home-server', 'Connected', 'default', 'muted', 'rest', ['remove-machine-workspace']],
    ['machine:dashboard', 'lab · /srv/dashboard', 'Password refused', 'error', 'error', 'rest', ['remove-machine-workspace']],
  ]);
  assert.equal(rows[0].phoneState, null, 'a phone says the state only when it is not connected');
  assert.equal(rows[1].phoneState.word, 'Password refused');
  assert.equal(rows[0].movedAt, Date.parse('2026-12-20T11:00:00.000Z'));
  assert.equal(rows[1].movedAt, 0);
  assert.deepEqual(rows[0].actions[0], { id: 'remove-machine-workspace', label: 'Remove the workspace…', danger: true });
  const going = inventory.machineWorkspaceRows([machine()], { removing: { 'home-server': true } })[0];

  assert.deepEqual([going.run.state, going.runLabel, going.tone, going.actions], ['removing', 'Removing', 'error', []]);
  assert.ok(inventory.workspaceHits(rows[0].workspace, rows[0].status, 'home-ser'), 'found by its name');
  assert.deepEqual(inventory.machineWorkspaceRows(null), []);
});

// ── The card and the sheet (sections 3 and 4) ─────────────────────────────────────────────────────────────────────

/** A split button: its face, and its caret's rows as buttons, each pressing `pick`. */
const SplitButton = {
  name:         'UiSplitButton',
  inheritAttrs: false,
  props:        ['options', 'value', 'menu', 'label', 'title', 'faceDisabled', 'busy', 'variant', 'block', 'moreSheet', 'testid', 'small', 'moreLabel', 'fit'],
  emits:        ['pick', 'more'],
  render() {
    return Vue.h('div', {
      'data-stub': 'UiSplitButton', 'data-testid': this.testid, 'data-face': this.options?.[0]?.id, 'data-busy': String(!!this.busy), 'data-face-disabled': String(!!this.faceDisabled), 'data-title': this.title || '', 'data-variant': this.variant, 'data-block': String(!!this.block),
    }, [
      Vue.h('button', { 'data-role': 'face', onClick: () => this.$emit('pick', this.value) }, this.$slots.default?.()),
      ...(this.menu || []).map((row) => Vue.h('button', {
        'data-row': row.id, 'data-caption': row.caption || '', 'data-disabled': String(!!row.disabled), 'data-description': row.description || '', onClick: () => this.$emit('pick', row.id),
      }, row.label || row.caption || '')),
      Vue.h('button', { 'data-role': 'more', onClick: () => this.$emit('more') }),
    ]);
  },
};

const slotted = (name, slots, tag = 'div') => ({
  name,
  inheritAttrs: false,
  props:        ['title', 'card', 'hover', 'subtitle', 'width', 'testid'],
  emits:        ['close'],
  render() {
    return Vue.h(tag, {
      'data-stub': name, 'data-title': this.title || this.card?.title || '', 'data-subtitle': this.subtitle || '', 'data-side': this.card?.side || '', 'data-hover': this.hover || '',
    }, [
      ...slots.map((slot) => (slot === 'trigger' ? this.$slots.trigger?.({ attrs: { 'data-trigger': '' } }) : this.$slots[slot]?.())).flat().filter(Boolean),
      Vue.h('button', { 'data-role': 'close', onClick: () => this.$emit('close') }),
    ]);
  },
});

const Facts = {
  name:  'UiFacts',
  props: ['rows', 'layout'],
  render() {
    return Vue.h('dl', { 'data-stub': 'UiFacts', 'data-layout': this.layout || 'aside' }, (this.rows || []).map((row) => Vue.h('div', { 'data-k': row.k },
      this.$slots[`value:${ row.slot || row.k }`]?.({ row }) || `${ row.k } ${ row.v }`)));
  },
};

const SecretInput = {
  name:  'UiSecretInput',
  props: ['modelValue', 'connection', 'ariaLabel', 'id', 'describedby', 'readonly'],
  emits: ['update:modelValue', 'enter'],
  methods: {
    focus() {
      this.$el.focus();
    },
  },
  render() {
    return Vue.h('input', {
      'data-stub': 'UiSecretInput', 'data-secret': this.connection, 'data-readonly': String(!!this.readonly), 'aria-label': this.ariaLabel, value: this.modelValue, onInput: (e) => this.$emit('update:modelValue', e.target.value), onKeydown: (e) => e.key === 'Enter' && this.$emit('enter'),
    });
  },
};

const ResultLine = {
  name:  'UiResultLine',
  props: ['tone', 'busy', 'id'],
  render() {
    return Vue.h('div', { 'data-stub': 'UiResultLine', 'data-tone': this.tone, 'data-busy': String(!!this.busy), id: this.id }, this.$slots.default?.());
  },
};

const ui = (names, tag = 'div') => Object.fromEntries(names.map((n) => [n, stub(n, { tag })]));
const UI = {
  ...ui(['Box', 'Row', 'Stack', 'UiField']),
  ...ui(['UiIconButton'], 'button'),
  ...ui(['UiText', 'UiCode', 'UiSpinner'], 'span'),
  UiNavItem:      stub('UiNavItem', { tag: 'a', slots: ['name', 'detail'] }),
  UiActionSheet:  stub('UiActionSheet'),
  UiSplitButton:  SplitButton,
  UiFacts:        Facts,
  UiSecretInput:  SecretInput,
  UiResultLine:   ResultLine,
  UiModal:        slotted('UiModal', ['default', 'footer']),
  NarrowMixin:    { data: () => ({ narrow: false }) },
};

/** MachineCard with its writes recorded: `answers` is what each check answers, in turn. */
function card({ answers = [{ state: 'connected', detail: {}, tools: {}, at: '' }], fail = null, check = null } = {}) {
  const calls = { checks: [], passwords: [] };
  const Card = compile('components/machines/MachineCard.vue', {
    ...UI,
    HoverCard:          slotted('HoverCard', ['trigger', 'body', 'foot']),
    ...words,
    checkMachine:       async(id) => {
      calls.checks.push(id);
      if (fail) {
        throw new Error(fail);
      }

      return check ? check() : (answers.shift() || { state: 'connected' });
    },
    setMachinePassword: async(id, password) => {
      calls.passwords.push([id, password]);
    },
    machineWorkspacePath: (name) => `/dev/c/_/machine-workspaces/${ name }`,
  });

  return { Card, calls };
}

function shown(Card, props) {
  const events = [];
  const view = mount(() => Vue.h(Card, {
    ...props,
    onAct:     (...said) => events.push(['act', ...said]),
    onChanged: () => events.push(['changed']),
    onChose:   () => events.push(['chose']),
    onClose:   () => events.push(['close']),
  }));
  const q = (sel) => view.host.querySelector(sel);

  return {
    ...view, events, q, text: () => said(view.host), face: () => q('[data-stub="UiSplitButton"]'),
  };
}

/** An element's text as read: each piece of text it holds, a space between them, as the page draws them apart. */
function said(el) {
  if (!el) {
    return null;
  }
  const walk = document.createTreeWalker(el, window.NodeFilter.SHOW_TEXT);
  const parts = [];

  while (walk.nextNode()) {
    parts.push(walk.currentNode.nodeValue);
  }

  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

test('the card: a cascade to the list\'s left titled with the name, its parts, and one split button at its foot', async(t) => {
  const { Card } = card();
  const c = shown(Card, { machine: machine({ signIn: 'password', publicKey: undefined, workspaces: [...machine().workspaces, { name: 'dashboard', folder: '/home/dev/dashboard', made: '' }] }) });

  t.after(() => c.unmount());
  await flush();
  const frame = c.q('[data-stub="HoverCard"]');

  assert.deepEqual([frame.dataset.title, frame.dataset.side, frame.dataset.hover], ['home', 'left', 'cascade']);
  assert.equal(c.q('[data-testid="machine-state-line"]'), null, 'connected: no state line');
  assert.equal(said(c.q('[data-testid="machine-where"]')), 'dev@home.invalid');
  assert.deepEqual([...c.q('[data-testid="machine-sign-in"]').children].map(said), ['Signs in with a password', 'SHA256:9fK2…Wq1c']);
  assert.equal(c.q('[data-testid="machine-sign-in"] [data-k="Host key"] [title]').getAttribute('title'), FP, 'the whole fingerprint in its title');
  assert.deepEqual([...c.q('[data-testid="machine-tools"]').children].map(said), ['tmux 3.3a', 'Claude Code 2.1.4', 'Antigravity Not found']);
  assert.match(c.text(), /Workspaces 2/);
  const rows = [...c.host.querySelectorAll('[data-testid^="machine-workspace-"]')];

  assert.deepEqual(rows.map((el) => [el.getAttribute('to'), said(el)]), [
    ['/dev/c/_/machine-workspaces/home-server', 'home-server ~/home-server'], ['/dev/c/_/machine-workspaces/dashboard', 'dashboard ~/dashboard'],
  ]);
  click(rows[0]);
  assert.deepEqual(c.events, [['chose']], 'a workspace opened puts the list away');
  const face = c.face();

  assert.deepEqual([face.dataset.face, face.dataset.variant, face.dataset.testid], ['open-folder', 'secondary', 'machine-card-face']);
  assert.deepEqual([...face.querySelectorAll('[data-row]')].map((el) => el.dataset.row), ['check', 'use-key', 'divider', 'remove']);
  assert.ok(c.q('[data-stub="HoverCard"] > [data-stub="Row"] > [data-stub="UiSplitButton"]'), 'in the card\'s foot');
  assert.equal(c.q('[data-stub="UiSecretInput"]'), null, 'nothing is typed in the card');
});

test('each workspace on the card and the sheet has its own remove, which the page asks about: the machine stays', async(t) => {
  for (const mode of ['card', 'sheet']) {
    const c = shown(card().Card, { machine: machine({ state: 'unreachable', workspaces: [...machine().workspaces, { name: 'dashboard', folder: '/home/dev/dashboard', made: '' }] }), mode });

    t.after(() => c.unmount());
    await flush();
    const buttons = [...c.host.querySelectorAll('[data-testid^="machine-remove-workspace-"]')];

    assert.deepEqual(buttons.map((el) => el.getAttribute('aria-label') || el.getAttribute('arialabel')), ['Remove the workspace home-server', 'Remove the workspace dashboard'], 'whatever the machine\'s state');
    assert.ok(buttons.every((el) => !el.closest('[data-stub="UiNavItem"]')), 'beside the link, not in it');
    click(buttons[1]);
    await flush();
    assert.deepEqual(c.events.map(([name, id, w]) => [name, id, w?.name, w?.folder]), [['act', 'remove-workspace', 'dashboard', '/home/dev/dashboard']], mode);
  }
});

test('the card in each state that has a fix: its state line, the fix\'s content, and its face', async(t) => {
  const { Card } = card();
  const at = async(m) => {
    const c = shown(Card, { machine: m });

    t.after(() => c.unmount());
    await flush();

    return c;
  };
  const refused = await at(machine({ state: 'key-refused' }));

  assert.equal(said(refused.q('[data-testid="machine-state-line"]')), 'home refused the key.');
  assert.equal(refused.q('[data-testid="machine-state-line"] [data-stub="UiText"]').getAttribute('tone'), 'error');
  const served = await at(machine({ state: 'key-refused', detail: { open: true } }));

  assert.deepEqual([...served.host.querySelectorAll('[data-testid="machine-state-line"] [data-stub="UiText"]')].map(said),
    ['home refused the key.', 'What is open keeps working.'], 'each line its own, while masters still serve the open tabs');
  assert.match(refused.text(), /On home ?, for dev ?, add this line to ~\/\.ssh\/authorized_keys:/);
  assert.deepEqual([...refused.host.querySelectorAll('[data-stub="UiText"][nowrap]')].map((el) => [said(el), el.getAttribute('size')]), [['home', 'sm'], ['dev', 'sm']], 'names do not break at a hyphen');
  assert.equal(said(refused.q('[data-testid="machine-key-line"]')), KEY);
  assert.deepEqual(['copy', 'copy-label'].map((a) => refused.q('[data-testid="machine-key-line"]').getAttribute(a)), [KEY, 'Copy the line'], 'the line itself is what Copy copies');
  assert.equal(refused.face().dataset.face, 'check');
  assert.equal((await at(machine({ state: 'connected' }))).q('[data-testid="machine-key-line"]'), null, 'a key that was taken needs no line');
  const typed = await at(machine({ state: 'password-refused', signIn: 'password' }));

  assert.equal(typed.q('[data-stub="UiSecretInput"]'), null, 'a new password is typed in the sheet, not the card');
  assert.equal(typed.face().dataset.face, 'password', 'whose face opens it');

  const changed = await at(machine({ state: 'host-key-changed', detail: { offered: FP2 } }));

  assert.deepEqual([...changed.q('[data-testid="machine-changed-keys"]').children].map(said), ['Was SHA256:9fK2…Wq1c', 'Now SHA256:Xa71…pQ0e'], 'cut in the card');
  assert.deepEqual([...changed.q('[data-testid="machine-sign-in"]').children].map(said), ['Signs in with a key'], 'no Host key: Was says it');
  assert.equal(changed.face().dataset.face, 'compare');
  const unread = await at(machine({ state: 'host-key-changed' }));

  assert.deepEqual([...unread.q('[data-testid="machine-changed-keys"]').children].map(said), ['Was SHA256:9fK2…Wq1c', 'Now Not read yet'], 'a new key not read yet');
  assert.equal(said(unread.q('[data-testid="machine-state-line"]')), 'home\'s host key changed. Check again to read the key it offers now.');
  assert.equal(unread.face().dataset.face, 'check', 'a check reads it');
  assert.equal((await at(machine())).q('[data-testid="machine-sign-in"] [data-k="Host key"]') !== null, true, 'in every other state it is there');

  const connecting = await at(machine({ state: 'connecting' }));

  assert.ok(connecting.q('[data-testid="machine-state-line"] [data-stub="UiSpinner"]'), 'a spinner while connecting');
  assert.deepEqual([connecting.face().dataset.faceDisabled, connecting.face().dataset.title], ['true', 'Waits until home is connected']);

  const unreachable = await at(machine({ state: 'unreachable', detail: { why: 'timeout' } }));

  assert.equal(said(unreachable.q('[data-testid="machine-state-line"]')), 'No answer from home.invalid: timed out. Workbench keeps trying.');
  assert.equal(unreachable.q('[data-testid="machine-state-line"] [data-stub="UiText"]').getAttribute('tone'), 'attention');
  const none = await at(machine({ workspaces: [] }));

  assert.match(none.text(), /Workspaces 0 No workspaces yet\./);
});

test('Check again runs one check, says it is signing in while it runs, and has the page read the machines again', async(t) => {
  let answer;
  const { Card, calls } = card({
    check: () => new Promise((resolve) => {
      answer = resolve;
    }),
  });
  const c = shown(Card, { machine: machine({ state: 'unreachable', detail: { why: 'timeout' } }) });

  t.after(() => c.unmount());
  await flush();
  click(c.face().querySelector('[data-role="face"]'));
  await flush();
  assert.deepEqual(calls.checks, ['k3x9q2m7ab']);
  assert.equal(c.face().dataset.busy, 'true');
  assert.equal(said(c.q('[data-testid="machine-state-line"]')), 'Signing in to home as dev…');
  assert.ok(c.q('[data-testid="machine-state-line"] [data-stub="UiSpinner"]'));
  click(c.face().querySelector('[data-role="face"]'));
  await flush();
  assert.deepEqual(calls.checks, ['k3x9q2m7ab'], 'a second press while it runs starts nothing');
  assert.deepEqual(c.events, [], 'nothing heard before the answer');
  answer({ state: 'unreachable', detail: { why: 'timeout' } });
  await flush();
  assert.deepEqual(c.events, [['changed']], 'then the page reads the machines again');
  assert.equal(c.face().dataset.busy, 'false');
  assert.equal(said(c.q('[data-testid="machine-state-line"]')), 'No answer from home.invalid: timed out. Workbench keeps trying.', 'the state\'s own words again');
  assert.equal(c.q('[data-testid="machine-result"]'), null, 'the card says nothing of a check that changed nothing');
});

test('a check that fails says why on the card; the card asks the page for the fixes it cannot run', async(t) => {
  const { Card } = card({ fail: 'The agent pod did not answer.' });
  const c = shown(Card, { machine: machine({ state: 'unreachable' }) });

  t.after(() => c.unmount());
  await flush();
  click(c.face().querySelector('[data-role="face"]'));
  await flush();
  assert.equal(c.q('[data-testid="machine-result"]').dataset.tone, 'error');
  assert.equal(said(c.q('[data-testid="machine-result"]')), 'The agent pod did not answer.');
  click(c.face().querySelector('[data-row="remove"]'));
  assert.deepEqual(c.events.at(-1), ['act', 'remove']);
  for (const [m, id] of [[machine({ state: 'new' }), 'finish'], [machine({ state: 'password-refused' }), 'password'], [machine({ state: 'host-key-changed', detail: { offered: FP2 } }), 'compare']]) {
    const other = shown(Card, { machine: m });

    t.after(() => other.unmount());
    await flush();
    click(other.face().querySelector('[data-role="face"]'));
    assert.deepEqual(other.events, [['act', id]], `${ m.state }: ${ id } is the page's`);
  }
  const pw = shown(Card, { machine: machine({ signIn: 'password' }) });

  t.after(() => pw.unmount());
  await flush();
  click(pw.face().querySelector('[data-row="use-key"]'));
  assert.deepEqual(pw.events, [['act', 'use-key']]);
});

test('Use a key instead, run by the page: the card spins and says it is adding the key, then shows the result', async(t) => {
  const { Card } = card();
  const working = Vue.ref('use-key');
  const result = Vue.ref(null);
  const view = mount(() => Vue.h(Card, { machine: machine({ signIn: 'password' }), working: working.value, said: result.value }));

  t.after(() => view.unmount());
  await flush();
  const q = (s) => view.host.querySelector(s);

  assert.equal(q('[data-stub="UiSplitButton"]').dataset.busy, 'true');
  assert.equal(said(q('[data-testid="machine-state-line"]')), 'Adding the key to home…');
  working.value = '';
  result.value = { tone: 'attention', text: 'home does not take keys.' };
  await flush();
  assert.equal(q('[data-testid="machine-state-line"]'), null);
  assert.deepEqual([q('[data-testid="machine-result"]').dataset.tone, said(q('[data-testid="machine-result"]'))], ['attention', 'home does not take keys.']);
});

test('Copy the key line copies the line and says so for two seconds', async(t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const copied = [];
  const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async(text) => copied.push(text) } }, configurable: true });
  t.after(() => Object.defineProperty(globalThis, 'navigator', was));
  const { Card } = card();
  const c = shown(Card, { machine: machine() });

  t.after(() => c.unmount());
  await flush();
  click(c.face().querySelector('[data-row="copy-key"]'));
  await flush();
  assert.deepEqual(copied, [KEY]);
  assert.deepEqual([c.q('[data-testid="machine-result"]').dataset.tone, said(c.q('[data-testid="machine-result"]'))], ['done', 'Copied the key line.']);
  mock.timers.tick(1999);
  await flush();
  assert.ok(c.q('[data-testid="machine-result"]'), 'still there before two seconds');
  mock.timers.tick(1);
  await flush();
  assert.equal(c.q('[data-testid="machine-result"]'), null, 'and gone at two');
});

test('Create workspace is the page\'s to open, from the card and from the sheet', async(t) => {
  for (const mode of ['card', 'sheet']) {
    const c = shown(card().Card, { machine: machine(), mode });

    t.after(() => c.unmount());
    await flush();
    click(c.face().querySelector('[data-role="face"]'));
    await flush();
    assert.deepEqual(c.events, [['act', 'open-folder']], mode);
  }
});

test('the sheet: what a machine is and is for, the card\'s parts, and a primary split button, full width on a phone', async(t) => {
  const { Card } = card();
  const c = shown(Card, { machine: machine({ state: 'host-key-changed', detail: { offered: FP2 } }), mode: 'sheet' });

  t.after(() => c.unmount());
  await flush();
  assert.equal(c.q('[data-stub="UiModal"]').dataset.title, 'home');
  assert.match(c.text(), /^A machine Workbench signs in to over SSH\. Its workspaces' terminals and chats work on it\./);
  const keys = c.q('[data-testid="machine-changed-keys"]');

  assert.deepEqual([...keys.querySelectorAll('[data-stub="UiCode"]')].map((el) => [said(el), el.hasAttribute('wrap'), el.hasAttribute('balance')]), [[FP, true, true], [FP2, true, true]], 'whole, in even lines, to compare by character');
  assert.deepEqual([...c.q('[data-testid="machine-sign-in"]').children].map(said), ['Signs in with a key'], 'no Host key here either');
  assert.equal(c.face().dataset.face, 'trust', 'the sheet asks');
  const unread = shown(Card, { machine: machine({ state: 'host-key-changed' }), mode: 'sheet' });

  t.after(() => unread.unmount());
  await flush();
  const notRead = unread.q('[data-testid="machine-key-not-read"]');

  assert.deepEqual([...unread.q('[data-testid="machine-changed-keys"]').querySelectorAll('[data-stub="UiCode"]')].map(said), [FP], 'Was whole, and no Now to compare');
  assert.deepEqual([said(notRead), notRead.getAttribute('size'), notRead.getAttribute('tone')], ['Not read yet', 'sm', 'muted']);
  assert.deepEqual([unread.face().dataset.face, [...unread.face().querySelectorAll('[data-row]')].map((el) => el.dataset.row)], ['check', ['remove']], 'Check again, and no Trust at all');
  assert.equal(c.q('[data-testid="machine-key-not-read"]'), null, 'a key that was read is not said to be unread');
  assert.deepEqual([c.face().dataset.variant, c.face().dataset.testid, c.face().dataset.block], ['primary', 'machine-sheet-face', 'false']);
  click(c.q('[data-role="close"]'));
  assert.deepEqual(c.events, [['close']]);

  const { Card: Phone } = card();

  Phone.mixins = [{ data: () => ({ narrow: true }) }];
  const p = shown(Phone, { machine: machine(), mode: 'sheet' });

  t.after(() => p.unmount());
  await flush();
  assert.equal(p.face().dataset.block, 'true', 'full width at the bottom on a phone');
  click(p.face().querySelector('[data-role="more"]'));
  await flush();
  assert.ok(p.q('[data-stub="UiActionSheet"]'), 'its caret as an action sheet');
});

test('the sheet takes a new password: Check and save waits for one, a refusal empties the field, a sign-in closes it', async(t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const { Card, calls } = card({ answers: [{ state: 'password-refused', detail: {} }, { state: 'connected', detail: {} }] });
  const c = shown(Card, { machine: machine({ state: 'password-refused', signIn: 'password' }), mode: 'sheet' });

  t.after(() => c.unmount());
  await flush();
  const field = () => c.q('[data-stub="UiSecretInput"]');

  assert.equal(field().getAttribute('aria-label'), 'Password for dev');
  assert.equal(field().dataset.secret, 'MACHINE_PASSWORD');
  assert.deepEqual([c.face().dataset.face, c.face().dataset.faceDisabled], ['save', 'true'], 'Check and save waits for the field');
  click(c.face().querySelector('[data-role="face"]'));
  await flush();
  assert.deepEqual(calls.passwords, [], 'nothing sent with nothing typed');
  field().value = 'hunter-two';
  field().dispatchEvent(new window.Event('input'));
  await flush();
  assert.equal(c.face().dataset.faceDisabled, 'false');
  key(field(), 'Enter');
  await flush(8);
  assert.deepEqual(calls.passwords, [['k3x9q2m7ab', 'hunter-two']], 'Enter is the face');
  assert.deepEqual(calls.checks, ['k3x9q2m7ab'], 'then one check with it');
  assert.equal(said(c.q('[data-testid="machine-result"]')), 'home refused that password too.');
  assert.equal(field().value, '', 'emptied');
  assert.equal(document.activeElement, field(), 'and focus back in it');
  field().value = 'hunter-three';
  field().dispatchEvent(new window.Event('input'));
  await flush();
  click(c.face().querySelector('[data-role="face"]'));
  await flush(8);
  assert.deepEqual([c.q('[data-testid="machine-result"]').dataset.tone, said(c.q('[data-testid="machine-result"]'))], ['done', 'Connected to home.']);
  assert.equal(c.events.filter(([e]) => e === 'close').length, 0, 'held a moment first');
  mock.timers.tick(999);
  assert.equal(c.events.filter(([e]) => e === 'close').length, 0, 'for a whole second');
  mock.timers.tick(1);
  assert.equal(c.events.filter(([e]) => e === 'close').length, 1, 'then it closes, as ConnectSheet does');
  const prompted = shown(card().Card, { machine: machine({ state: 'password-refused', detail: { prompt: 'Verification code:' } }), mode: 'sheet' });

  t.after(() => prompted.unmount());
  await flush();
  assert.equal(prompted.q('[data-stub="UiSecretInput"]'), null, 'a prompt that is no password asks for none');
});

// ── Add a machine (section 5, M3) ──────────────────────────────────────────────────────────────────────────────

const Input = {
  name:  'UiInput',
  props: ['modelValue', 'placeholder', 'ariaLabel', 'type', 'disabled', 'autocomplete'],
  emits: ['update:modelValue', 'keydown'],
  render() {
    return Vue.h('input', {
      'data-stub': 'UiInput', 'aria-label': this.ariaLabel, placeholder: this.placeholder, value: this.modelValue, onInput: (e) => this.$emit('update:modelValue', e.target.value), onKeydown: (e) => this.$emit('keydown', e),
    });
  },
};

const Field = {
  name:  'UiField',
  props: ['label', 'error'],
  render() {
    return Vue.h('div', { 'data-stub': 'UiField', 'data-label': this.label, 'data-error': this.error || '' }, this.$slots.default?.());
  },
};

/** What a first try with a key the machine has not seen comes to, on one that takes `methods`. */
const refusal = (methods, state = 'key-refused') => ({ state, detail: { methods } });
const CONNECTED = { state: 'connected', detail: {}, tools: { tmux: false, claude: '2.1.4', agy: false } };

function adder({ scan = [], pin = [], checks = [], add = null } = {}) {
  const calls = {
    added: [], scans: 0, pins: [], passwords: [], checks: [], removed: [],
  };
  const fail = (what) => (what instanceof Error ? Promise.reject(what) : Promise.resolve(what));
  let made = machine({ state: 'new', pinned: null });
  const Sheet = compile('components/machines/AddMachineSheet.vue', {
    ...UI,
    UiField:            Field,
    UiInput:            Input,
    ...words,
    ...ssh,
    addMachine:         async(asked) => {
      calls.added.push(asked);
      if (add) {
        throw add;
      }
      made = { ...machine({ state: 'new', pinned: null }), ...asked };

      return made;
    },
    scanMachine:        () => {
      calls.scans += 1;

      return fail(scan.shift() || { type: 'ssh-ed25519', fingerprint: FP });
    },
    pinMachine:         (id, fingerprint) => {
      calls.pins.push(fingerprint);

      return fail(pin.shift() || { ...made, pinned: { type: 'ssh-ed25519', fingerprint } });
    },
    setMachinePassword: async(id, password) => {
      calls.passwords.push(password);
    },
    checkMachine:       (id, signIn) => {
      calls.checks.push(signIn);

      return fail(checks.shift() || CONNECTED);
    },
    removeMachine:      async(id) => {
      calls.removed.push(id);
    },
  });

  return { Sheet, calls };
}

function sheet(Sheet, props = {}) {
  const connected = [];
  const created = [];
  const view = shown(Sheet, { ...props, onConnected: () => connected.push(true), onCreate: (m) => created.push(m) });
  const fill = async(el, value) => {
    el.value = value;
    el.dispatchEvent(new window.Event('input'));
    await flush();
  };
  const input = (label) => view.q(`[data-stub="UiInput"][aria-label="${ label }"]`);
  const secret = () => view.q('[data-stub="UiSecretInput"]');

  return {
    ...view,
    connected,
    created,
    input,
    secret,
    type:    (label, value) => fill(input(label), value),
    password: (value) => fill(secret(), value),
    step:    () => view.q('[data-step]').dataset.step,
    result:  () => said(view.q('[data-testid="add-machine-result"]')),
    errorOf: (label) => view.q(`[data-stub="UiField"][data-label="${ label }"]`).dataset.error,
    label:   () => said(view.face().querySelector('[data-role="face"]')),
    rows:    () => [...view.face().querySelectorAll('[data-row]')].map((el) => el.dataset.row),
    title:   () => [view.q('[data-stub="UiModal"]').dataset.title, view.q('[data-stub="UiModal"]').dataset.subtitle],
    press:   async(id = 'face') => {
      click(id === 'face' ? view.face().querySelector('[data-role="face"]') : view.face().querySelector(`[data-row="${ id }"]`));
      await flush(10);
    },
  };
}

test('one line says how to connect: the name follows it until one is typed, and what is wrong is said before anything is made', async(t) => {
  const { Sheet, calls } = adder();
  const s = sheet(Sheet, { machines: [machine()] });

  t.after(() => s.unmount());
  await flush();
  assert.deepEqual(s.title(), ['Add a machine', '']);
  assert.match(s.text(), /^A computer you reach over SSH, such as a server, a VM or a Windows PC\. Each of its folders can be a workspace, with terminals and chats that work on it\./);
  assert.deepEqual([...s.host.querySelectorAll('[data-stub="UiInput"]')].map((el) => [el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.value]),
    [['SSH command', 'ssh dev@home-server', ''], ['Name', 'home-server', '']]);
  assert.deepEqual([s.label(), s.rows()], ['Connect', []]);
  await s.press();
  assert.deepEqual([s.errorOf('SSH command'), s.errorOf('Name')], ['Type how you connect to it, such as ssh dev@home-server.', ''], 'one thing to do, said once');
  await s.type('SSH command', 'ssh home.example.com');
  assert.equal(s.errorOf('SSH command'), '', 'typing on takes the error away');
  assert.equal(s.input('Name').value, 'home-2', 'named for its address, past the machine called home');
  await s.press();
  assert.equal(s.errorOf('SSH command'), 'Add the user to sign in as, such as dev@home.example.com.');
  await s.type('SSH command', 'ssh dev@home.invalid');
  await s.press();
  assert.equal(s.errorOf('SSH command'), 'You already have this machine: it is home.');
  await s.type('Name', 'home');
  await s.press();
  assert.deepEqual([s.errorOf('SSH command'), s.errorOf('Name')], ['You already have this machine: it is home.', ''], 'the same machine by the same name is said once');
  await s.type('SSH command', 'ssh dev@lab.example.com');
  assert.equal(s.input('Name').value, 'home', 'a typed name stays');
  await s.press();
  assert.deepEqual([s.errorOf('SSH command'), s.errorOf('Name')], ['', 'You already have a machine called home.']);
  await s.type('Name', '-lab');
  await s.press();
  assert.equal(s.errorOf('Name'), 'Use letters, digits and dashes.');
  await s.type('Name', '');
  await s.press();
  assert.equal(s.errorOf('Name'), 'Give it a name.');
  await s.type('SSH command', 'ssh dev@lab2.example.com');
  assert.equal(s.input('Name').value, 'lab2', 'emptied, it follows the command again');
  assert.deepEqual([calls.added, calls.scans], [[], 0], 'nothing made while something is wrong');
});

test('Connect, the fingerprint, Continue, then the password a machine asks for; nothing signs in before Continue (M3)', async(t) => {
  const { Sheet, calls } = adder({ checks: [refusal('publickey,password'), refusal('publickey,password', 'password-refused'), CONNECTED] });
  const s = sheet(Sheet);

  t.after(() => s.unmount());
  await flush();
  await s.type('SSH command', 'ssh dev@home.example.com -p 2222');
  key(s.input('SSH command'), 'Enter');
  await flush(10);
  assert.deepEqual(calls.added, [{
    name: 'home', host: 'home.example.com', user: 'dev', port: 2222, signIn: 'key',
  }]);
  assert.deepEqual([calls.scans, s.step(), s.title()], [1, 'key', ['Connect to home', 'dev@home.example.com:2222']]);
  assert.equal(said(s.q('[data-testid="add-machine-fingerprint"]')), `ED25519 ${ FP }`);
  assert.match(s.text(), /home\.example\.com has this fingerprint:.*Are you sure you want to continue\? To check it, run ssh-keygen -lf \/etc\/ssh\/ssh_host_ed25519_key\.pub on home and compare\./);
  assert.deepEqual([s.label(), s.rows()], ['Continue', ['back']]);
  assert.deepEqual([calls.checks, calls.pins], [[], []], 'no sign-in before the person said so');
  await s.press();
  assert.deepEqual([calls.pins, calls.checks], [[FP], ['']], 'the key the person saw is pinned, then Workbench\'s key is tried');
  assert.deepEqual([s.step(), s.result()], ['sign-in', ''], 'its refusal is no error: the machine wants a password');
  assert.deepEqual([s.secret().getAttribute('aria-label'), s.secret().dataset.secret, document.activeElement === s.secret()], ['Password for dev', 'MACHINE_PASSWORD', true]);
  assert.deepEqual([s.label(), s.face().dataset.faceDisabled, s.rows()], ['Connect', 'true', ['use-key', 'back']]);
  key(s.secret(), 'Enter');
  await flush(10);
  assert.equal(calls.checks.length, 1, 'nothing typed: nothing sent');
  await s.password('one');
  key(s.secret(), 'Enter');
  await flush(10);
  assert.deepEqual([s.result(), s.secret().value, document.activeElement === s.secret()], ['home refused the password.', '', true]);
  await s.password('two');
  await s.press();
  assert.deepEqual([calls.passwords, calls.checks], [['one', 'two'], ['', '', '']], 'one sign-in a press');
  assert.equal(s.connected.length, 1);
  // Added, and nothing else is asked for: a workspace on it is the caret's (the person, 2026-12-24).
  assert.deepEqual([s.step(), s.title(), s.label(), s.rows()], ['connected', ['home is connected', 'dev@home.example.com:2222'], 'Done', ['create']]);
  assert.equal(said(s.q('[data-testid="add-machine-connected"]')), 'You can create a workspace on it now, or whenever you want one.');
  assert.deepEqual([s.secret(), s.q('[data-testid="add-machine-result"]')], [null, null], 'nothing of the sign-in is left');
  const closes = () => s.events.filter(([name]) => name === 'close').length;

  assert.deepEqual([s.created, closes()], [[], 0], 'nothing by itself');
  await s.press('create');
  assert.deepEqual(s.created.map((m) => [m.id, m.state, m.tools.tmux]), [['k3x9q2m7ab', 'connected', false]], 'handed to the page as it is now');
  assert.equal(closes(), 0);
  await s.press();
  assert.deepEqual([closes(), s.created.length], [1, 1], 'Done closes it');
  assert.ok(s.events.some(([e]) => e === 'changed'), 'the list hears of it');
});

test('a machine that takes only keys gives one command to run, with the person\'s own ssh options; a password is not offered', async(t) => {
  const { Sheet, calls } = adder({ checks: [refusal('publickey'), refusal('publickey'), CONNECTED] });
  const s = sheet(Sheet);
  const command = `ssh -i "~/my key.pem" dev@home.example.com "umask 077; mkdir -p ~/.ssh; printf '\\n%s\\n' '${ KEY }' >> ~/.ssh/authorized_keys"`;

  t.after(() => s.unmount());
  await flush();
  await s.type('SSH command', 'ssh -i "~/my key.pem" dev@home.example.com');
  await s.press();
  await s.press();
  assert.equal(s.step(), 'sign-in');
  assert.equal(s.secret(), null);
  assert.match(s.text(), /Run this where you already sign in to home ?, then connect\. It adds Workbench's key\./);
  assert.equal(s.q('[data-testid="add-machine-key-command"]').getAttribute('copy'), command);
  assert.deepEqual([s.face().dataset.faceDisabled, s.rows()], ['false', ['copy-key', 'back']]);
  await s.press();
  assert.equal(s.result(), 'home refused the key. Run the command above, then connect again.');
  await s.press();
  assert.deepEqual([s.connected.length, calls.passwords], [1, []]);
});

test('a Windows PC is known by its SSH server: where its fingerprint is, and one PowerShell command that adds the key', async(t) => {
  const { Sheet } = adder({ scan: [{ type: 'ssh-ed25519', fingerprint: FP, os: 'windows' }], checks: [refusal('publickey')] });
  const s = sheet(Sheet);

  t.after(() => s.unmount());
  await flush();
  await s.type('SSH command', 'dev@home.example.com');
  await s.press();
  assert.ok(s.text().includes('ssh-keygen -lf C:\\ProgramData\\ssh\\ssh_host_ed25519_key.pub'), s.text());
  await s.press();
  assert.match(s.text(), /Run this on home ?in PowerShell as an administrator, then connect\. It adds Workbench's key\./);
  assert.equal(s.q('[data-testid="add-machine-key-command"]').getAttribute('copy'), ssh.windowsAddKeyCommand(KEY));
  assert.match(s.text(), /If dev is not an administrator there, add only the key line, to \.ssh\\authorized_keys in their home\./);
});

test('password and key are changed for each other, and dev-api is told when it goes back to the key', async(t) => {
  const { Sheet, calls } = adder({ checks: [refusal('publickey,password'), refusal('publickey,password', 'password-refused'), refusal('publickey,password'), CONNECTED] });
  const s = sheet(Sheet);

  t.after(() => s.unmount());
  await flush();
  await s.type('SSH command', 'dev@home.example.com');
  await s.press();
  await s.press();
  await s.press('use-key');
  assert.ok(s.q('[data-testid="add-machine-key-command"]').getAttribute('copy').startsWith('ssh dev@home.example.com "umask'));
  assert.deepEqual(s.rows(), ['use-password', 'copy-key', 'back']);
  await s.press('use-password');
  await s.password('one');
  await s.press();
  await s.press('use-key');
  assert.equal(s.result(), '', 'the password\'s refusal goes with it');
  await s.press();
  assert.equal(calls.checks.at(-1), 'key', 'its record says password by now');
  await s.press();
  assert.equal(calls.checks.at(-1), '', 'said once');
  assert.equal(s.connected.length, 1);
});

test('what a machine asks that is no password, or takes no password, says to use a key', async(t) => {
  const { Sheet } = adder({ checks: [refusal('keyboard-interactive'), { state: 'password-refused', detail: { prompt: 'Verification code:' } }, refusal('publickey', 'password-refused')] });
  const s = sheet(Sheet);

  t.after(() => s.unmount());
  await flush();
  await s.type('SSH command', 'dev@home.example.com');
  await s.press();
  await s.press();
  await s.password('one');
  await s.press();
  assert.equal(s.result(), 'home asked "Verification code:", which is not a password. Use a key instead.');
  await s.password('one');
  await s.press();
  assert.equal(s.result(), 'home does not take passwords. Use a key instead.');
});

test('a key that changed before Continue is compared again; a machine not reached keeps its step; a corrected command makes it again', async(t) => {
  const changed = Object.assign(new Error('home now offers another key'), { status: 409 });
  const { Sheet, calls } = adder({
    scan: [{ type: 'ssh-ed25519', fingerprint: FP }, { type: 'ssh-ed25519', fingerprint: FP2 }], pin: [changed], checks: [{ state: 'unreachable', detail: { why: 'timeout' } }, refusal('password')],
  });
  const s = sheet(Sheet);

  t.after(() => s.unmount());
  await flush();
  await s.type('SSH command', 'dev@home.example.com');
  await s.press();
  await s.press();
  assert.deepEqual([s.step(), s.result(), calls.checks], ['key', 'home.example.com offered a different key just now. Compare this one.', []], 'nothing pinned, nothing tried');
  assert.equal(said(s.q('[data-testid="add-machine-fingerprint"]')), `ED25519 ${ FP2 }`);
  await s.press();
  assert.deepEqual([calls.pins, s.step(), s.result()], [[FP, FP2], 'key', 'No answer from home.example.com: timed out.'], 'lost after the pin: Continue tries again');
  await s.press();
  assert.equal(s.step(), 'sign-in');
  await s.press('back');
  assert.deepEqual([s.step(), s.input('SSH command').value], ['where', 'dev@home.example.com']);
  await s.press();
  assert.deepEqual([calls.added.length, s.step()], [1, 'sign-in'], 'unchanged and pinned: straight back to the sign-in');
  await s.press('back');
  await s.type('SSH command', 'dev@home2.example.com');
  await s.press();
  assert.deepEqual([calls.removed, calls.added.length, calls.added[1].host, s.step()], [['k3x9q2m7ab'], 2, 'home2.example.com', 'key'], 'what was made with the old address goes');

  // dev-api's 502 for a machine the agent pod could not reach says it in section 1's words (dev-api/machines.mjs).
  const far = adder({ scan: [Object.assign(new Error('No answer from lab.example.com: timed out.'), { status: 502 })] });
  const f = sheet(far.Sheet);

  t.after(() => f.unmount());
  await flush();
  await f.type('SSH command', 'dev@lab.example.com');
  await f.press();
  assert.deepEqual([f.step(), f.result(), f.label()], ['where', 'No answer from lab.example.com: timed out.', 'Connect']);

  const taken = sheet(adder({ add: Object.assign(new Error('You already have a machine called home.'), { status: 409 }) }).Sheet);

  t.after(() => taken.unmount());
  await flush();
  await taken.type('SSH command', 'dev@home.example.com');
  await taken.press();
  assert.equal(taken.errorOf('Name'), 'You already have a machine called home.', 'dev-api\'s refusal under the field');
});

test('N2: Finish adding opens where it stopped: never pinned, at the key it offers now; pinned, with the key tried again first', async(t) => {
  const never = adder();
  const fresh = sheet(never.Sheet, { machine: machine({ state: 'new', pinned: null }) });

  t.after(() => fresh.unmount());
  assert.deepEqual([fresh.step(), fresh.face().dataset.faceDisabled], ['key', 'true'], 'Continue waits for a key to show');
  await flush();
  assert.deepEqual([never.calls.scans, fresh.face().dataset.faceDisabled], [1, 'false']);

  const added = adder();
  const done = sheet(added.Sheet, { machine: machine({ state: 'new' }) });

  t.after(() => done.unmount());
  await flush(10);
  assert.deepEqual([added.calls.scans, added.calls.checks, done.connected.length], [0, [''], 1], 'its line was added meanwhile: nothing to ask');

  const only = adder({ checks: [refusal('publickey')] });
  const keys = sheet(only.Sheet, { machine: machine({ state: 'new', port: 2222, detail: { methods: 'publickey' } }) });

  t.after(() => keys.unmount());
  await flush(10);
  assert.ok(keys.q('[data-testid="add-machine-key-command"]').getAttribute('copy').startsWith('ssh -p 2222 dev@home.invalid "umask'), 'the plain command, as what was typed is not kept');

  const typed = adder();
  const password = sheet(typed.Sheet, { machine: machine({ state: 'new', signIn: 'password', publicKey: undefined }) });

  t.after(() => password.unmount());
  await flush(10);
  assert.deepEqual([typed.calls.checks, !!password.secret()], [[], true], 'one given a password asks for it, and tries nothing by itself');
});

test('a password typed while the key is tried by itself is kept when the key is refused', async(t) => {
  let answer;
  const { Sheet, calls } = adder({ checks: [new Promise((resolve) => {
    answer = resolve;
  }), CONNECTED] });
  const s = sheet(Sheet, { machine: machine({ state: 'new', detail: { methods: 'publickey,password' } }) });

  t.after(() => s.unmount());
  await flush();
  assert.equal(s.secret().dataset.readonly, 'false');
  await s.password('typed early');
  answer(refusal('publickey,password'));
  await flush(10);
  assert.equal(s.secret().value, 'typed early');
  await s.press();
  assert.deepEqual([calls.passwords, s.connected.length], [['typed early'], 1]);
});

// ── Create workspace on a machine ────────────────────────────────────────────────────────────────────────────────────────────

function opener({ tree = { '~/': ['/home/dev', ['app', 'Home Server', '.config']] }, add = [] } = {}) {
  const calls = { read: [], added: [], pushed: [] };
  const Sheet = compile('components/machines/OpenFolderSheet.vue', {
    ...UI,
    ...ui(['Box', 'UiIcon']),
    UiButton:             stub('UiButton', { tag: 'button' }),
    UiNavItem:            stub('UiNavItem', { tag: 'button', slots: ['glyph', 'name'] }),
    UiField:              Field,
    UiInput:              Input,
    ...words,
    ...ssh,
    machinePathKept,
    addMachineWorkspace:  async(id, asked) => {
      calls.added.push([id, asked]);
      const next = add.shift();

      if (next instanceof Error) {
        throw next;
      }

      return { name: asked.name };
    },
    machineWorkspacePath: (name) => `/dev/c/_/machine-workspaces/${ name }`,
    readMachineFolders:   async(id, folder) => {
      calls.read.push(folder);
      if (typeof tree[folder] === 'function') {
        return tree[folder]();
      }
      if (!tree[folder]) {
        throw Object.assign(new Error(`No folder ${ folder } on home.`), { status: 400 });
      }

      return { folder: tree[folder][0], folders: tree[folder][1] };
    },
  });

  Sheet.mixins = [...(Sheet.mixins || []), { beforeCreate() {
    this.$router = { push: (to) => calls.pushed.push(to) };
  } }];

  return { Sheet, calls };
}

function folderSheet(Sheet, props = {}) {
  const view = shown(Sheet, { machine: machine(), machines: [machine()], ...props });
  const input = () => view.q('[data-stub="UiInput"]');

  return {
    ...view,
    input,
    rows:   () => [...view.host.querySelectorAll('[data-testid="open-folder-row"]')],
    names:  () => [...view.host.querySelectorAll('[data-testid="open-folder-row"]')].map(said),
    list:   () => said(view.q('[data-testid="open-folder-list"]')),
    result: () => said(view.q('[data-testid="open-folder-result"]')),
    type:   async(value) => {
      input().value = value;
      input().dispatchEvent(new window.Event('input'));
      await flush();
    },
    open: async() => {
      click(view.q('[data-testid="open-folder-open"]'));
      await flush(10);
    },
  };
}

test('on Windows the folders are Windows\' own: backslashes, either typed, up to the drives, and one named for the folder', async(t) => {
  const { Sheet, calls } = opener({
    tree: {
      '~\\': ['/c/Users/dev', ['Home Server']], '~\\Home Server\\': ['/c/Users/dev/Home Server', []], 'C:\\Users\\': ['/c/Users', ['dev']], 'C:\\': ['/c', ['Users']], '\\': ['/', ['c', 'd']], 'D:\\': ['/d', ['work']], 'D:/work/': ['/d/work', []],
    },
  });
  const pc = machine({ os: 'windows', tools: { tmux: false, claude: false, agy: false } });
  const s = folderSheet(Sheet, { machine: pc, machines: [pc] });
  const up = async() => {
    click(s.q('[data-testid="open-folder-up"]'));
    await flush(10);

    return s.input().value;
  };

  t.after(() => s.unmount());
  await flush(10);
  assert.deepEqual([s.input().value, s.input().getAttribute('placeholder'), s.names()], ['~\\', '~\\', ['Home Server']]);
  assert.equal(said(s.q('[data-testid="open-folder-no-tmux"]')), 'A terminal ends if the connection drops.', 'no word of a tmux Windows has none of');
  click(s.rows()[0]);
  await flush(10);
  assert.equal(s.input().value, '~\\Home Server\\');
  assert.deepEqual([await up(), await up(), await up(), await up()], ['~\\', 'C:\\Users\\', 'C:\\', '\\']);
  assert.deepEqual([s.names(), s.q('[data-testid="open-folder-up"]')], [['C:', 'D:'], null], 'the drives, with nothing above them');
  click(s.rows()[1]);
  await flush(10);
  assert.deepEqual([s.input().value, s.names()], ['D:\\', ['work']]);
  await s.type('D:/work/');
  key(s.input(), 'Enter');
  await flush(10);
  assert.deepEqual(calls.added, [['k3x9q2m7ab', { name: 'work', folder: 'D:/work' }]]);
});

test('Create workspace on a machine starts in the home, goes in and up by press, and makes one named for the folder', async(t) => {
  const { Sheet, calls } = opener({
    tree: {
      '~/': ['/home/dev', ['app', 'Home Server', '.config']], '~/Home Server/': ['/home/dev/Home Server', []], '/home/': ['/home', ['dev']], '/': ['/', ['home']],
    },
  });
  const s = folderSheet(Sheet);

  t.after(() => s.unmount());
  await flush(10);
  assert.deepEqual([s.q('[data-stub="UiModal"]').dataset.title, s.q('[data-stub="UiModal"]').dataset.subtitle], ['Create a workspace on home', 'dev@home.invalid']);
  assert.match(s.text(), /^Pick its folder\. Its terminals and chats work there\./);
  assert.deepEqual([calls.read, s.input().value, s.names()], [['~/'], '~/', ['app', 'Home Server']], 'hidden ones are left out');
  assert.equal(s.q('[data-testid="open-folder-no-tmux"]'), null);
  click(s.rows()[1]);
  await flush(10);
  assert.deepEqual([s.input().value, s.list()], ['~/Home Server/', '.. No folders in here.']);
  click(s.q('[data-testid="open-folder-up"]'));
  await flush(10);
  assert.equal(s.input().value, '~/', 'up from a folder of the home is the home');
  click(s.q('[data-testid="open-folder-up"]'));
  await flush(10);
  click(s.q('[data-testid="open-folder-up"]'));
  await flush(10);
  assert.deepEqual([s.input().value, s.q('[data-testid="open-folder-up"]')], ['/', null], 'nothing is above the root');
  await s.type('~/Home Server/');
  key(s.input(), 'Enter');
  await flush(10);
  assert.deepEqual(calls.added, [['k3x9q2m7ab', { name: 'home-server-2', folder: '~/Home Server' }]], 'home-server is taken by another folder');
  assert.deepEqual([calls.pushed, s.events], [['/dev/c/_/machine-workspaces/home-server-2'], [['changed'], ['close']]]);
});

test('typing narrows the list, a dot shows hidden folders, and a slash reads the folder it names', async(t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const { Sheet, calls } = opener({ tree: { '~/': ['/home/dev', ['app', 'Home Server', '.config']], '~/app/': ['/home/dev/app', ['src']] } });
  const s = folderSheet(Sheet, { machine: machine({ tools: { tmux: false } }) });

  t.after(() => s.unmount());
  await flush();
  assert.equal(said(s.q('[data-testid="open-folder-no-tmux"]')), 'home has no tmux, so a terminal ends if the connection drops.');
  await s.type('~/ser');
  assert.deepEqual([s.names(), calls.read.length], [['Home Server'], 1], 'nothing more is read for that');
  await s.type('~/.c');
  assert.deepEqual(s.names(), ['.config']);
  await s.type('~/zz');
  assert.match(s.list(), /No folder here matches\./);
  await s.type('~/app/');
  mock.timers.tick(249);
  await flush();
  assert.equal(calls.read.length, 1);
  mock.timers.tick(1);
  await flush();
  assert.deepEqual([calls.read.at(-1), s.names()], ['~/app/', ['src']]);
  await s.type('~/nope/');
  mock.timers.tick(250);
  await flush();
  assert.deepEqual([s.names(), s.result()], [[], 'No folder ~/nope/ on home.']);
  await s.type('~/');
  assert.equal(s.result(), '', 'typing on takes the error away');
});

test('an answer to a folder left since is not shown', async(t) => {
  let late;
  const { Sheet } = opener({ tree: { '~/': ['/home/dev', ['app']], '~/app/': () => new Promise((resolve) => {
    late = resolve;
  }) } });
  const s = folderSheet(Sheet);

  t.after(() => s.unmount());
  await flush(10);
  click(s.rows()[0]);
  await flush(10);
  await s.type('~/');
  late({ folder: '/home/dev/app', folders: ['src'] });
  await flush(10);
  assert.deepEqual(s.names(), ['app']);
  assert.equal(s.q('[data-testid="open-folder-result"]').dataset.busy, 'false', 'and nothing is left spinning');
});

test('a folder that is a workspace already is gone back to; a name taken meanwhile is stepped past; any other refusal is said', async(t) => {
  const again = opener();
  const s = folderSheet(again.Sheet, { machines: [machine({ workspaces: [{ name: 'mine', folder: '/home/dev/app' }] })] });

  t.after(() => s.unmount());
  await flush(10);
  const label = () => said(s.q('[data-testid="open-folder-open"]'));

  assert.equal(label(), 'Create workspace');
  await s.type('~/app');
  assert.equal(label(), 'Open mine', 'said before it is pressed');
  await s.open();
  assert.deepEqual([again.calls.added, again.calls.pushed], [[], ['/dev/c/_/machine-workspaces/mine']]);

  const taken = () => Object.assign(new Error('You already have a machine workspace called app.'), { status: 409 });
  const raced = opener({ add: [taken()] });
  const r = folderSheet(raced.Sheet);

  t.after(() => r.unmount());
  await flush(10);
  await r.type('~/app');
  await r.open();
  assert.deepEqual(raced.calls.added.map(([, asked]) => asked.name), ['app', 'app-2']);

  const away = opener({ add: [Object.assign(new Error('home is unreachable, not connected.'), { status: 409 })] });
  const a = folderSheet(away.Sheet);

  t.after(() => a.unmount());
  await flush(10);
  await a.open();
  assert.deepEqual([away.calls.added, a.result(), away.calls.pushed], [[['k3x9q2m7ab', { name: 'home', folder: '~' }]], 'home is unreachable, not connected.', []], 'the home itself is named for the machine');
});

// ── The confirmations (section 6) ────────────────────────────────────────────────────────────────────────────────

const { default: ask } = await import('../components/ask.ts');

function asker({
  scanned = FP2, useKey = { signIn: 'key', accepted: true, publicKey: KEY }, fail = null, removed = { removed: true },
} = {}) {
  const calls = [];
  const fails = [fail].flat().filter(Boolean).map((e) => (typeof e === 'string' ? new Error(e) : e));
  const Ask = compile('components/machines/RemoveMachine.vue', {
    UiDialog:           stub('UiDialog'),
    ask,
    ...words,
    showMachineNotice,
    devApiSaid: (e, status) => e?.status === status && e.answeredBy === 'dev-api',
    checkMachine:           async(id) => calls.push(['check', id]),
    pinMachine:             async(id, fp) => calls.push(['pin', id, fp]),
    removeMachine:          async(id) => {
      calls.push(['remove', id]);
      if (fails.length) {
        throw fails.shift();
      }

      return removed;
    },
    removeMachineWorkspace: async(name) => {
      calls.push(['remove-workspace', name]);
      if (fails.length) {
        throw fails.shift();
      }

      return removed;
    },
    scanMachine:            async(id) => {
      calls.push(['scan', id]);

      return { type: 'ssh-ed25519', fingerprint: scanned };
    },
    useKeyOnMachine:        async(id) => {
      calls.push(['use-key', id]);

      return useKey;
    },
  });

  return { Ask, calls };
}

/** A dialog nothing went wrong in has no alert. */
function noAlert(mounted, Dialog) {
  const plain = mounted(() => Vue.h(Dialog, { title: 'Remove home?' }));
  const alert = plain.host.querySelector('[role="alert"]');

  plain.unmount();

  return alert;
}

function dialogs(Ask) {
  const holder = Vue.ref(null);
  const events = [];
  const view = mount(() => Vue.h(Ask, { ref: holder, onChanged: () => events.push('changed') }));
  const dialog = () => view.host.querySelector('[data-stub="UiDialog"]');
  const answer = async(yes) => {
    const vm = holder.value;

    vm.asking.answer(yes);
    await flush(8);
  };

  return {
    ...view, vm: () => holder.value, dialog, answer, events,
  };
}

test('a remove that failed says so in its dialog, which stays up, and the same press tries again', async(t) => {
  const { Ask, calls } = asker({ fail: ['The agent pod did not answer.', Object.assign(new Error('signal is aborted'), { name: 'AbortError' }), new TypeError('Failed to fetch')] });
  const d = dialogs(Ask);

  t.after(() => d.unmount());
  await flush();
  const gone = d.vm().removeMachine(machine());
  let settled = false;

  gone.finally(() => (settled = true));
  await flush();
  for (const said of ['home was not removed: The agent pod did not answer.', 'home was not removed: it took too long to answer.', 'home was not removed: this Rancher could not be reached.']) {
    await d.answer(true);
    assert.equal(d.dialog()?.getAttribute('error'), said);
    assert.notEqual(d.dialog().getAttribute('busy'), 'true', 'its button can be pressed again');
    assert.deepEqual([settled, d.events], [false, []]);
  }
  await d.answer(true);
  assert.equal(await gone, true);
  assert.deepEqual([d.dialog(), calls.length, d.events], [null, 4, ['changed']]);
});

test('a failed remove can be given up, and one already gone is a remove that worked', async(t) => {
  const { Ask, calls } = asker({ fail: ['no', Object.assign(new Error('You have no machine k3x9q2m7ab.'), { status: 404, answeredBy: 'dev-api' }), Object.assign(new Error('gone'), { status: 404 }), 'no'] });
  const d = dialogs(Ask);

  t.after(() => d.unmount());
  await flush();
  const kept = d.vm().removeMachine(machine());

  await flush();
  await d.answer(true);
  await d.answer(false);
  assert.deepEqual([await kept, d.dialog()], [false, null]);

  const gone = d.vm().removeMachine(machine());

  await flush();
  await d.answer(true);
  assert.equal(await gone, true, 'dev-api says there is no such machine');

  const workspace = d.vm().removeWorkspace({ name: 'home-server', folder: '~' }, machine());

  await flush();
  await d.answer(true);
  assert.equal(d.dialog().getAttribute('error'), 'home-server was not removed: gone', 'a 404 of something else is a failure');
  // Closed while the next try runs: with no dialog to say it in, the failure is the caller's to say.
  d.vm().asking.answer(true);
  d.vm().asking.answer(false);
  await assert.rejects(workspace, /^Error: no$/);
  assert.deepEqual([d.dialog(), calls.length], [null, 4]);
});

test('each confirmation asks first in section 6\'s words, then runs its work with the dialog up', async(t) => {
  const { Ask, calls } = asker();
  const d = dialogs(Ask);

  t.after(() => d.unmount());
  await flush();
  const gone = d.vm().removeMachine(machine());

  await flush();
  assert.deepEqual([d.dialog().getAttribute('title'), d.dialog().getAttribute('confirmlabel'), d.dialog().getAttribute('danger')], ['Remove home?', 'Remove', 'true']);
  assert.match(d.dialog().getAttribute('note'), /ends in workbench-k3x9q2m7ab/);
  assert.deepEqual(calls, [], 'nothing before the answer');
  await d.answer(true);
  assert.equal(await gone, true);
  assert.deepEqual(calls, [['remove', 'k3x9q2m7ab']]);
  assert.deepEqual(d.events, ['changed']);

  const kept = d.vm().removeWorkspace({ name: 'home-server', folder: '/home/dev/home-server' }, machine());

  await flush();
  assert.equal(d.dialog().getAttribute('title'), 'Remove the workspace home-server?');
  await d.answer(false);
  assert.equal(await kept, false);
  assert.deepEqual(calls, [['remove', 'k3x9q2m7ab']], 'a no removes nothing');
  assert.deepEqual(d.events, ['changed'], 'and changes nothing');
  const removed = d.vm().removeWorkspace({ name: 'home-server', folder: '/home/dev/home-server' }, machine());

  await flush();
  await d.answer(true);
  assert.equal(await removed, true);
  assert.deepEqual(calls.at(-1), ['remove-workspace', 'home-server']);
});

test('trusting a changed key pins the one the sheet showed, then checks; one it could not show is never asked about', async(t) => {
  const { Ask, calls } = asker();
  const d = dialogs(Ask);

  t.after(() => d.unmount());
  await flush();
  const said = d.vm().trust(machine({ state: 'host-key-changed', detail: { offered: FP2 } }));

  await flush();
  assert.equal(d.dialog().getAttribute('title'), 'Trust home\'s new host key?');
  assert.ok(!d.dialog().getAttribute('message').includes('SHA256:'), 'the question names no key');
  assert.deepEqual(calls, [], 'nothing before the answer');
  await d.answer(true);
  assert.equal(await said, true);
  assert.deepEqual(calls, [['pin', 'k3x9q2m7ab', FP2], ['check', 'k3x9q2m7ab']]);
  calls.length = 0;
  // Checked before the rejection is awaited: a question asked instead would wait for an answer that never comes.
  const refused = assert.rejects(d.vm().trust(machine({ state: 'host-key-changed' })), { message: 'home\'s new key has not been read yet. Check again first.' });

  await flush();
  assert.equal(d.vm().asking, null, 'no question for a key nobody saw');
  assert.deepEqual(calls, [], 'no scan and no pin');
  await refused;
});

test('Use a key instead answers its result line: taken, or refused naming the line it added', async(t) => {
  const yes = asker();
  const d = dialogs(yes.Ask);

  t.after(() => d.unmount());
  await flush();
  const taken = d.vm().useKey(machine({ signIn: 'password', publicKey: undefined }));

  await flush();
  assert.equal(d.dialog().getAttribute('title'), 'Sign in to home with a key?');
  await d.answer(true);
  assert.deepEqual(await taken, { tone: 'done', text: 'home now signs in with a key.' });
  const no = asker({ useKey: { signIn: 'password', accepted: false, publicKey: KEY } });
  const e = dialogs(no.Ask);

  t.after(() => e.unmount());
  await flush();
  const refused = e.vm().useKey(machine({ signIn: 'password', publicKey: undefined }));

  await flush();
  await e.answer(true);
  assert.deepEqual(await refused, words.machineUseKeyResult(machine(), false), 'the line named from the answer, though the machine had none before');
  const not = e.vm().useKey(machine({ signIn: 'password' }));

  await flush();
  await e.answer(false);
  assert.equal(await not, null);
  assert.deepEqual(no.calls, [['use-key', 'k3x9q2m7ab']], 'a no tries nothing');
});

// ── The Workspaces page (section 7, W5, W6) ──────────────────────────────────────────────────────────────────

/** The Workspaces page with no pod workspace, its machines' path and its agent recorded. */
function workspacesPage({ start = null, answer = true, removedAnswer = { removed: true } } = {}) {
  const calls = {
    watched: {}, stops: [], prompts: [], nudged: [], asked: [], removed: [], pushed: [], notices: [],
  };
  const deps = {
    ...Object.fromEntries(['Box', 'Row', 'Stack', 'UiActionSheet', 'UiBanner', 'UiChip', 'UiDialog', 'UiDot', 'UiEmptyState', 'UiHeading', 'UiInput', 'UiLink', 'UiRowTable', 'UiSkeleton', 'UiTabBar', 'UiText'].map((n) => [n, stub(n)])),
    Page:                 stub('Page', { slots: ['actions'] }),
    UiButton:             stub('UiButton', { tag: 'button' }),
    UiSplitButton:        SplitButton,
    ask:                  {
      data:    () => ({ asking: null }),
      methods: {
        async askQuestion(q) {
          calls.asked.push(q.title);
          if (answer instanceof Error) {
            throw answer;
          }
          if (answer) {
            await q.work?.();
          }

          return answer;
        },
      },
    },
    MembersSheet:         stub('MembersSheet'),
    OpenFolderSheet:      {
      name: 'OpenFolderSheet', props: ['machine', 'machines'], emits: ['close', 'changed'], render() {
        return Vue.h('div', { 'data-stub': 'OpenFolderSheet', 'data-machine': this.machine.id, onClick: () => this.$emit('changed'), onDblclick: () => this.$emit('close') });
      },
    },
    // Main's filter bar (0.3.1033): the page's own words come through, the bar is a stub.
    UiLinkAction:         stub('UiLinkAction'),
    WorkspacesFilterBar:  stub('WorkspacesFilterBar'),
    ...workspaceFilter,
    CREATE_WORKSPACE_PROMPT,
    refreshPromptFacts:   async() => {},
    headingPromptNow:     (kind) => makePrompt(kind, { defaultRepo: 'example/app' }),
    promptAgentWith:      (...args) => {
      calls.prompts.push(args);

      return start ? start() : Promise.resolve('conversation-1');
    },
    NarrowMixin:          { data: () => ({ narrow: false }) },
    subscribeNow:         () => () => {},
    listAllWorkspaces:    async() => [],
    listWorkspacesAll:    async() => [],
    listSharedWorkspaces: async() => [],
    markWorkspaceSeen:    async() => {},
    takeRegistrar:        () => null,
    registrarState:       {},
    deleteWorkspace:      async() => {},
    setWorkspaceRunning:  async() => {},
    meNow:                { record: null },
    readMe:               async() => null,
    installState:         { admin: false },
    meRecordKeeps,
    listApps:             async() => [],
    watch:                (p, cb, opts) => {
      calls.watched[p] = { cb, every: opts?.every };

      return () => calls.stops.push(p);
    },
    nudge:                  (p, opts) => calls.nudged.push([p, opts]),
    machinesIn:             (doc) => doc?.machines || [],
    machineWorkspacePath:   (name) => `/dev/c/_/machine-workspaces/${ name }`,
    machineConversationRoute,
    removeMachineWorkspace: async(name) => {
      calls.removed.push(name);

      return removedAnswer;
    },
    showMachineNotice:      (said) => calls.notices.push(said),
    machineWorkspaceRemoveQuestion: words.machineWorkspaceRemoveQuestion,
    onConversations:      (cb) => {
      calls.heard = cb;

      return () => {};
    },
    restConversation:     async() => {},
    workspaceStatuses:    async() => {},
    knownStatus:          () => null,
    statusLine:           () => '',
    stageName:            () => '',
    attentionTone:        () => '',
    attentionReason:      () => '',
    workspaceTitle:       (w) => w.name,
    unread:               () => false,
    loadSeen:             async() => {},
    agentLabel:           (state) => `agent ${ state }`,
    agentOf:              () => null,
    statusDoc:            { at: 1 },
    workspaceCostIn,
    stopQuestion,
    ROLES,
    roleOf,
    ago,
    FIRST_RUN_EMPTY,
    ...inventory,
    attentionRank,
    LEGACY_WORKSPACE_APPS: [],
    DEV_PRODUCT:           'dev',
    BLANK_CLUSTER:         '_',
    WORKSPACE_ROUTE:       'workspace',
    MY_WORK_ROUTE:         'my-work',
  };
  const Page = compile('pages/WorkspacesPage.vue', deps);
  const holder = Vue.ref(null);
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render: () => Vue.h(Page, { ref: holder }) });

  app.config.globalProperties.$route = { query: {} };
  app.config.globalProperties.$store = {};
  app.config.globalProperties.$router = { push: (to) => calls.pushed.push(to) };
  app.directive('clean-tooltip', {});
  app.mount(host);

  return {
    calls, host, vm: () => holder.value, create: () => host.querySelector('[data-testid="dev-workspaces-create"]'), unmount() {
      app.unmount();
      host.remove();
    },
  };
}

const lab = () => machine({
  id: 'lab0000001', name: 'lab', state: 'password-refused', made: '2026-12-20T09:00:00.000Z', workspaces: [{ name: 'dashboard', folder: '/home/dev/dashboard', made: '' }],
});

test('the page reads the machines on their own topic; Create workspace is a split button opening a folder on each', async(t) => {
  const p = workspacesPage();

  t.after(() => p.unmount());
  await flush();
  assert.equal(p.calls.watched['/me/machines']?.every, 15_000);
  assert.equal(p.create().dataset.stub, 'UiButton', 'no machine: the plain button');
  p.calls.watched['/me/machines'].cb({ machines: [machine(), lab()] });
  await flush();
  const button = p.create();

  assert.deepEqual([button.dataset.stub, button.dataset.face, button.dataset.variant], ['UiSplitButton', 'create', 'primary'], 'Create workspace is still its face');
  assert.deepEqual([...button.querySelectorAll('[data-row]')].map((el) => [el.dataset.row, el.dataset.caption, el.textContent, el.dataset.disabled, el.dataset.description]), [
    ['on-a-machine', 'On a machine', 'On a machine', 'false', ''],
    ['machine:k3x9q2m7ab', '', 'Create workspace on home', 'false', ''],
    ['machine:lab0000001', '', 'Create workspace on lab', 'true', 'lab is not connected'],
  ]);
  click(button.querySelector('[data-row="machine:lab0000001"]'));
  click(button.querySelector('[data-row="on-a-machine"]'));
  await flush();
  const folder = () => p.host.querySelector('[data-stub="OpenFolderSheet"]');

  assert.equal(folder(), null, 'a machine not connected, and the caption, open nothing');
  click(button.querySelector('[data-row="machine:k3x9q2m7ab"]'));
  await flush();
  assert.equal(folder().dataset.machine, 'k3x9q2m7ab');
  click(folder());
  assert.deepEqual(p.calls.nudged, [['/me/machines', { force: true }]], 'a workspace made: the machines are read again now');
  folder().dispatchEvent(new window.Event('dblclick'));
  await flush();
  assert.equal(folder(), null);
  assert.deepEqual(p.calls.prompts, [], 'and no agent is started for it');
  click(button.querySelector('[data-role="face"]'));
  await flush();
  assert.equal(p.calls.prompts[0][0], CREATE_WORKSPACE_PROMPT, 'its face is the workspace prompt, naming no issue (0.3.1028)');
  p.unmount();
  assert.ok(p.calls.stops.includes('/me/machines'));
});

test('Create workspace spins while the agent opens, and a failure says why', async(t) => {
  let open;
  const p = workspacesPage({
    start: () => new Promise((resolve, reject) => {
      open = { resolve, reject };
    }),
  });

  t.after(() => p.unmount());
  await flush();
  p.calls.watched['/me/machines'].cb({ machines: [machine()] });
  await flush();
  click(p.create().querySelector('[data-role="face"]'));
  await flush();
  assert.equal(p.create().dataset.busy, 'true');
  click(p.create().querySelector('[data-role="face"]'));
  await flush();
  assert.equal(p.calls.prompts.length, 1, 'a second press starts nothing');
  open.reject(new Error('No agent pod.'));
  await flush();
  assert.equal(p.create().dataset.busy, 'false');
  assert.equal(p.vm().error, 'No agent pod.');
});

test('a machine\'s workspaces are rows of Mine, opened at their page; Remove asks, then shows it going until it leaves', async(t) => {
  const p = workspacesPage();

  t.after(() => p.unmount());
  await flush();
  p.calls.watched['/me/machines'].cb({ machines: [machine(), lab()] });
  await flush();
  const vm = p.vm();

  assert.deepEqual(vm.mineRows.map((r) => [r.key, r.to, r.where]), [
    ['machine:home-server', '/dev/c/_/machine-workspaces/home-server', 'home · ~/home-server'],
    ['machine:dashboard', '/dev/c/_/machine-workspaces/dashboard', 'lab · ~/dashboard'],
  ]);
  assert.deepEqual(vm.scopeTabs[0], { id: 'mine', label: 'Mine', count: 2 }, 'counted in Mine');
  assert.equal(vm.mineRows[0].movedOn, new Date('2026-12-20T11:00:00.000Z').toLocaleString());
  assert.equal(vm.mineRows[1].moved, '', 'no time, no "ago"');
  assert.equal(vm.metaOf(vm.mineRows[0]).split(' · ').slice(0, 2).join(' · '), 'home · ~/home-server', 'a phone\'s quiet line says where it is');
  assert.equal(vm.metaOf(vm.mineRows[1]), 'lab · ~/dashboard');
  const row = vm.mineRows[0];

  await vm.pick(row, 'remove-machine-workspace');
  assert.deepEqual(p.calls.asked, ['Remove the workspace home-server?']);
  assert.deepEqual(p.calls.removed, ['home-server']);
  assert.deepEqual(p.calls.nudged, [['/me/machines', { force: true }]], 'read again now');
  await flush();
  assert.deepEqual([vm.mineRows[0].runLabel, vm.mineRows[0].actions], ['Removing', []], 'going, with nothing more to do to it');
  p.calls.watched['/me/machines'].cb({ machines: [machine(), lab()] });
  await flush();
  assert.equal(vm.mineRows[0].runLabel, 'Removing', 'still going while the list has it');
  p.calls.watched['/me/machines'].cb({ machines: [machine({ workspaces: [] }), lab()] });
  await flush();
  assert.deepEqual(vm.machineRemoving, {}, 'gone from the list, no longer going');
  assert.deepEqual(vm.mineRows.map((r) => r.key), ['machine:dashboard']);
  vm.pick(vm.mineRows[0], 'open');
  assert.deepEqual(p.calls.pushed, ['/dev/c/_/machine-workspaces/dashboard'], 'Open goes to its page');
});

test('B3: a machine workspace whose chat asks is in Needs you, and one whose chat works in Agent working (C11)', async(t) => {
  const p = workspacesPage();

  t.after(() => p.unmount());
  await flush();
  p.calls.watched['/me/machines'].cb({ machines: [machine({ workspaces: [{ name: 'home-server', folder: '/home/dev/home-server', made: '' }, { name: 'backups', folder: '/home/dev/backups', made: '' }] }), lab()] });
  p.calls.heard({
    conversations: [
      { id: 'm-home-server-1', kind: 'machine', workspace: '', machineWorkspace: 'home-server', state: 'input', alive: true, changedAt: '2026-12-20T11:30:00.000Z' },
      { id: 'm-backups-1', kind: 'machine', workspace: '', machineWorkspace: 'backups', state: 'working', alive: true, changedAt: '2026-12-20T11:20:00.000Z' },
    ],
  });
  await flush();
  const vm = p.vm();

  assert.deepEqual(vm.groups.map((g) => [g.id, g.rows.map((r) => r.name)]), [
    ['needs', ['home-server']], ['working', ['backups']], ['rest', ['dashboard']],
  ]);
  const [asking, working] = [vm.groups[0].rows[0], vm.groups[1].rows[0]];

  assert.deepEqual([asking.signal, asking.tone], [{ words: 'agent input', tone: 'asking' }, 'asking']);
  assert.deepEqual([working.signal, working.tone], [{ words: 'agent working', tone: 'working' }, 'working']);
  assert.equal(vm.groups[2].rows[0].signal, null, 'nothing said for a quiet one');
  assert.equal(asking.movedOn, new Date('2026-12-20T11:30:00.000Z').toLocaleString(), 'it moved when its chat did');
  assert.deepEqual(asking.to, { path: '/dev/c/_/machine-workspaces/home-server', query: { open: 'conversation', focus: 'm-home-server-1' } }, 'Open lands on the chat that asks');
  assert.equal(working.to, '/dev/c/_/machine-workspaces/backups');
  vm.pick(asking, 'open');
  assert.deepEqual(p.calls.pushed, [asking.to]);
  // Mutations: the page not passing `conversations` - every machine workspace is in the rest; `to` without the query.
});

test('a removal that left chats hands dev-api\'s answer to the shell\'s notice, from either confirmation; one that ended them all, none', async(t) => {
  const left = { removed: true, notEnded: ['m-lab-1'], said: 'A chat could not be ended.' };
  const { Ask } = asker({ removed: left });
  const d = dialogs(Ask);

  t.after(() => {
    d.unmount();
    closeMachineNotice();
  });
  await flush();
  closeMachineNotice();
  const gone = d.vm().removeMachine(machine());

  await flush();
  assert.equal(machineNotice.toast, null, 'nothing before the answer');
  await d.answer(true);
  assert.equal(await gone, true);
  assert.deepEqual([machineNotice.toast?.said, machineNotice.toast?.notEnded], ['A chat could not be ended.', ['m-lab-1']]);
  closeMachineNotice();
  const workspace = d.vm().removeWorkspace({ name: 'lab', folder: '/home/dev/lab' }, machine());

  await flush();
  await d.answer(true);
  await workspace;
  assert.deepEqual(machineNotice.toast?.notEnded, ['m-lab-1'], 'a workspace\'s too');
  closeMachineNotice();

  const kept = d.vm().removeMachine(machine());

  await flush();
  await d.answer(false);
  assert.equal(await kept, false);
  assert.equal(machineNotice.toast, null, 'a no ends nothing, and says nothing');

  const all = dialogs(asker().Ask);

  t.after(() => all.unmount());
  await flush();
  const clean = all.vm().removeMachine(machine());

  await flush();
  await all.answer(true);
  await clean;
  assert.equal(machineNotice.toast, null, 'every chat ended: no notice');

  // The Workspaces page's Remove hands its answer up the same way.
  const page = workspacesPage({ removedAnswer: left });

  t.after(() => page.unmount());
  await flush();
  page.calls.watched['/me/machines'].cb({ machines: [machine()] });
  await flush();
  await page.vm().removeMachineWorkspace(page.vm().mineRows[0]);
  assert.deepEqual(page.calls.notices, [left]);
  const declined = workspacesPage({ answer: false, removedAnswer: left });

  t.after(() => declined.unmount());
  await flush();
  declined.calls.watched['/me/machines'].cb({ machines: [machine()] });
  await flush();
  await declined.vm().removeMachineWorkspace(declined.vm().mineRows[0]);
  assert.deepEqual(declined.calls.notices, [], 'a no hands nothing up');
});

test('a no removes nothing; a failed remove says why; a phone\'s sheets are found by key, Create workspace\'s with its caption', async(t) => {
  const no = workspacesPage({ answer: false });

  t.after(() => no.unmount());
  await flush();
  no.calls.watched['/me/machines'].cb({ machines: [machine()] });
  await flush();
  await no.vm().removeMachineWorkspace(no.vm().mineRows[0]);
  assert.deepEqual([no.calls.removed, no.calls.nudged, no.vm().machineRemoving], [[], [], {}]);
  const failed = workspacesPage({ answer: new Error('agents-api did not answer') });

  t.after(() => failed.unmount());
  await flush();
  failed.calls.watched['/me/machines'].cb({ machines: [machine()] });
  await flush();
  await failed.vm().removeMachineWorkspace(failed.vm().mineRows[0]);
  assert.equal(failed.vm().error, 'Could not remove home-server: agents-api did not answer');
  const vm = no.vm();

  vm.sheetFor = 'machine:home-server';
  assert.equal(vm.sheetRow.key, 'machine:home-server');
  vm.sheetFor = 'create';
  assert.deepEqual(vm.sheetRow.actions.map((a) => [a.id, a.caption || '']), [['machine:k3x9q2m7ab', 'On a machine']], 'the group named on its first row');
  assert.equal(vm.sheetRow.title, 'Create workspace');
  await vm.pick(vm.sheetRow, 'machine:k3x9q2m7ab');
  assert.equal(vm.folderMachine?.id, 'k3x9q2m7ab', 'and its rows open a folder as the caret\'s do');
  assert.equal(vm.sheetFor, '', 'the sheet goes');
});

// ── The primitives it widened ────────────────────────────────────────────────────────────────────────────────────

test('UiRadioGroup draws a choice\'s description under its label, and a choice with none as it was', async(t) => {
  const Radio = compile('ui/base/UiRadioGroup.vue', {});
  const picked = [];
  const view = mount(() => Vue.h(Radio, {
    modelValue: 'key',
    options:    [{ value: 'key', label: 'A key Workbench makes', description: 'You add one line.' }, { value: 'password', label: 'A password' }],
    'onUpdate:modelValue': (v) => picked.push(v),
  }));

  t.after(() => view.unmount());
  await flush();
  const [keyed, plain] = view.host.querySelectorAll('label');

  assert.ok(keyed.classList.contains('ui-radio-group__option--described'));
  assert.deepEqual([...keyed.querySelectorAll('.ui-radio-group__words > span')].map((el) => el.textContent), ['A key Workbench makes', 'You add one line.']);
  assert.equal(keyed.querySelector('.ui-radio-group__description').textContent, 'You add one line.');
  assert.ok(!plain.classList.contains('ui-radio-group__option--described'));
  assert.deepEqual([...plain.children].map((el) => [el.tagName, el.textContent]), [['INPUT', ''], ['SPAN', 'A password']], 'no description: the label alone, as before');
  plain.querySelector('input').dispatchEvent(new window.Event('change'));
  assert.deepEqual(picked, ['password']);
});

test('HoverCard draws its foot last, right-aligned, only when it is given one; DevDialog its note under the message', async(t) => {
  const { placeMenu } = await import('../menu-place.mjs');
  const { openLayer, depthOf } = await import('../components/layers.ts');
  const { aimAt, hoverOpen } = await import('../components/hover-open.ts');
  const UiPopover = compile('components/DevPopover.vue', {
    placeMenu, depthOf, openLayer, hoverOpen, aimAt,
  });
  const Row = { name: 'Row', props: ['justify'], render() {
    return Vue.h('div', { 'data-stub': 'Row', 'data-justify': this.justify || '' }, this.$slots.default?.());
  } };
  const Card = compile('components/HoverCard.vue', {
    ...Object.fromEntries(['Box', 'Stack', 'UiIcon', 'UiLink', 'UiText'].map((n) => [n, stub(n)])), Row, UiPopover,
  });
  const anchor = document.createElement('button');

  document.body.appendChild(anchor);
  t.after(() => anchor.remove());
  const footed = mount(() => Vue.h(Card, { card: { title: 'home', anchor } }, { body: () => Vue.h('p', { 'data-body': '' }), foot: () => Vue.h('button', { 'data-foot': '' }) }));

  t.after(() => footed.unmount());
  await flush();
  const foot = document.querySelector('[data-testid="hover-card-foot"]');

  assert.ok(foot && foot.querySelector('[data-foot]'), 'the foot, in its row');
  assert.equal(foot.dataset.justify, 'end');
  const stack = foot.parentElement;

  assert.equal(stack.lastElementChild, foot, 'last in the card');
  footed.unmount();
  const plain = mount(() => Vue.h(Card, { card: { title: 'home', anchor } }, { body: () => Vue.h('p', { 'data-body': '' }) }));

  t.after(() => plain.unmount());
  await flush();
  assert.ok(document.querySelector('[data-body]'));
  assert.equal(document.querySelector('[data-testid="hover-card-foot"]'), null, 'none without one');
  plain.unmount();

  const Dialog = compile('components/DevDialog.vue', {
    RcButton: { ...stub('RcButton', { tag: 'button' }), methods: { focus() {} } }, DevModal: stub('DevModal', { slots: ['footer'] }), UiField: stub('UiField'),
  });
  const failed = mount(() => Vue.h(Dialog, { title: 'Remove home?', error: 'home was not removed: no.' }));

  assert.deepEqual([failed.host.querySelector('[role="alert"]')?.textContent.trim(), noAlert(mount, Dialog)], ['home was not removed: no.', null]);
  failed.unmount();
  const noted = mount(() => Vue.h(Dialog, { title: 'Remove home?', message: 'Its terminals stop.', note: 'Remove the line yourself.' }));

  t.after(() => noted.unmount());
  await flush();
  const paragraphs = [...noted.host.querySelectorAll('p')].map((el) => [el.dataset.testid || '', el.textContent.trim()]);

  assert.deepEqual(paragraphs, [['', 'Its terminals stop.'], ['dev-dialog-note', 'Remove the line yourself.']]);
  const bare = mount(() => Vue.h(Dialog, { title: 'Remove home?', message: 'Its terminals stop. Its files stay.' }));

  t.after(() => bare.unmount());
  await flush();
  assert.equal(bare.host.querySelector('[data-testid="dev-dialog-note"]'), null, 'no note, no paragraph');
  // Names that must not break at their hyphen (review 10042, b): each one a box of its own, where it stands as a word.
  const named = mount(() => Vue.h(Dialog, {
    title: 'Remove m-dev?', message: 'Its workspaces go too: m-dev-2 and proj-a. Nothing on m-dev is deleted, nor on m-devpw or xm-dev.', note: 'Remove the line that ends in workbench-k3x9 on m-dev yourself.', whole: ['m-dev', 'm-dev-2', 'proj-a', 'workbench-k3x9', '', null],
  }));

  t.after(() => named.unmount());
  await flush();
  const [message, note] = [...named.host.querySelectorAll('p')];
  const pieces = (p) => [...p.querySelectorAll('.dev-dialog__whole')].map((el) => el.textContent);

  assert.deepEqual(pieces(message), ['m-dev-2', 'proj-a', 'm-dev'], 'not inside m-devpw or xm-dev');
  assert.equal(message.textContent, 'Its workspaces go too: m-dev-2 and proj-a. Nothing on m-dev is deleted, nor on m-devpw or xm-dev.', 'the words as they were');
  assert.deepEqual(pieces(note), ['workbench-k3x9', 'm-dev']);
  const dotted = mount(() => Vue.h(Dialog, { title: 'Remove?', message: 'On axb, a.b and a.b.c.', whole: ['a.b', 'a.b.c'] }));

  t.after(() => dotted.unmount());
  await flush();
  assert.deepEqual(pieces(dotted.host.querySelector('p')), ['a.b', 'a.b.c'], 'matched as written, not as a pattern, the longer name first');
  assert.equal(bare.host.querySelector('.dev-dialog__whole'), null, 'none named, the message as it is');
  assert.equal(bare.host.querySelector('p').textContent, 'Its terminals stop. Its files stay.');
  assert.match(read('components/DevDialog.vue').split('<style')[1].replace(/\s+/g, ' '), /&__whole \{ display: inline-block; \}/, 'a box that moves whole, and breaks inside only when wider than the dialog');
});

// ── The source rules ─────────────────────────────────────────────────────────────────────────────────────────────

test('the card, the sheet and the confirmations are drawn with the ui primitives only, the password in UiSecretInput', () => {
  for (const file of ['components/machines/MachineCard.vue', 'components/machines/AddMachineSheet.vue', 'components/machines/OpenFolderSheet.vue', 'components/machines/RemoveMachine.vue']) {
    const source = read(file);

    assert.doesNotMatch(source, /<style|style="|:style=|\sclass="|:class=/, `${ file }: no styles of its own`);
    assert.doesNotMatch(source, /<(div|span|input|button|p|a|ul|li|label)\b/, `${ file }: no raw elements`);
  }
  assert.doesNotMatch(read('components/machines/MachineCard.vue'), /<UiInput[\s\S]{0,200}password/i, 'the password is no plain input');
  assert.doesNotMatch(read('components/machines/AddMachineSheet.vue'), /<UiInput[^>]*v-model="password"/);
  // The rows' cells are UiRowTable's slots, drawn in the visual checks: a machine workspace's second line is where it is.
  const workspaces = read('pages/WorkspacesPage.vue');

  assert.match(workspaces, /<UiText\n\s+v-else-if="row\.where"\n\s+size="xs"\n\s+tone="muted"\n\s+:data-testid="`dev-workspaces-where-\$\{ row\.name \}`"\n\s+>\n\s+\{\{ row\.where \}\}/);
  assert.match(workspaces, /:block="narrow"\n\s+:more-sheet="narrow"\n\s+testid="dev-workspaces-create"\n\s+@pick="createPicked"\n\s+@more="sheetFor = 'create'"/, 'a phone\'s caret is a sheet, the button full width');
});
