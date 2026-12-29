// A workspace's Tools sheet, mounted: Storybook and Rancher said "not running" beside a Stop that called nothing, so
// neither could be started; a person's own running tool drew its Stop as a line; and the link's number counted the
// browser and the master, which run for everybody and are not in the sheet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, flush, mount, stub, Vue,
} from './sfc-mount-rig.mjs';
import { roomModule, roomPieces } from './room-rig.mjs';
import { ROOM_NONE, roomInLine, roomToolNotice } from '../room-words.mjs';
import { roomPreviewCapacity } from '../room-previews.mjs';

const calls = [];
const opened = [];
let refuse = '';
/** What a start is answered with on a Rancher with no room. */
let inLine = null;

/** What dev-api does with each call: the tool as it is after it, or a refusal. */
const act = (name, answer) => async(workspace, kind, minutes) => {
  calls.push([name, workspace, kind, ...(minutes ? [minutes] : [])]);
  if (refuse) {
    throw new Error(refuse);
  }

  return answer?.(workspace, kind);
};

/** The split button as it draws: its face, and the rows its caret can pick (a `divider` row is a line). */
const UiSplitButton = {
  name: 'UiSplitButton', props: ['options', 'disabled', 'label', 'testid'], emits: ['pick'],
  render() {
    return Vue.h('div', { 'data-tool': this.testid, 'aria-label': this.label }, [
      Vue.h('button', { disabled: this.disabled, onClick: () => this.$emit('pick', this.options[0].id) }, this.$slots.default?.()),
      ...this.options.slice(1).map((o) => (o.divider ? Vue.h('hr') : Vue.h('button', { onClick: () => this.$emit('pick', o.id) }, o.label))),
    ]);
  },
};
const UiListRow = stub('UiListRow', { slots: ['title', 'meta', 'actions'] });
const room = roomModule((path, init) => {
  calls.push(['line', JSON.parse(init.body).do]);

  return { done: [], refused: [], line: [] };
});
const { RoomAction } = roomPieces(room);
const Tools = compile('components/WorkspaceTools.vue', {
  ...Object.fromEntries(['Box', 'Card', 'Row', 'Stack', 'UiBadge', 'UiButton', 'UiCopyButton', 'UiDialog', 'UiEmptyState', 'UiIcon', 'UiLink', 'UiList', 'UiModal', 'UiText'].map((name) => [name, stub(name)])),
  UiBanner:     { name: 'UiBanner', props: ['label'], render() { return Vue.h('p', { role: 'alert' }, this.label); } },
  UiLinkAction: stub('UiLinkAction', { tag: 'a' }),
  UiListRow,
  UiSplitButton,
  RoomAction, ROOM_NONE, roomInLine, roomToolNotice, canPauseHere: room.canPauseHere, openRoomFor: room.openRoomFor, roomFound: room.roomFound, lineLeft: room.lineLeft, lineNow: room.lineNow, startAnswered: room.startAnswered,
  workspaceTools:        async() => [],
  startTool:             act('start', (workspace, kind) => ({ kind, workspace, running: true, ready: false, detail: 'starting', ...(inLine ? { line: inLine } : {}) })),
  stopTool:              act('stop'),
  renewTool:             act('renew', (workspace, kind) => ({ kind, workspace, running: true, ready: true, proxy: '/p/' })),
  adminStopUserTool:     act('admin stop'),
  isUserToolKind:        (kind) => kind.startsWith('u-'),
  toolHref:              (tool) => (tool.proxy ? `https://here.example${ tool.proxy }` : ''),
  toolShut:              (tool) => tool.shut || '',
  adminAnswer:           async() => true,
  toolLogsHref:          (workspace, kind) => `https://here.example/${ workspace }/${ kind }/logs`,
  toolState:             (tool) => (!tool.running ? 'Not running' : tool.ready ? 'Running' : 'Starting…'),
  TOOLS:                 { storybook: { label: 'Storybook' }, rancher: { label: 'Rancher' } },
  TOOLS_SHOWN:           ['storybook', 'rancher'],
  DEFAULT_LEASE_MINUTES: 90,
  promptAgentWith:       async() => {},
  hookPromptHelp:        () => ({ prompt: 'p' }),
  previewState:          async() => null,
  agentShares:           async() => [],
  STATIC_SHARE_COPY:     { what: 'w', why: 'y' },
  SHARE_PROMPTS:         [],
  sharePromptSent:       (prompt) => prompt,
  staticSites:           () => [],
  watch:                 () => () => {},
  pageVisit:             () => ({ onVisit: () => () => {}, visited: () => false }),
});

window.open = (url) => opened.push(url);

/** The sheet, open on `tools`, as `role` sees it. */
async function sheet(tools, role = 'owner') {
  calls.length = 0;
  opened.length = 0;
  refuse = '';
  let it = null;
  const page = mount(() => Vue.h({
    ...Tools,
    created() {
      it = this;
      Object.defineProperty(this, '$store', { value: {} });
    },
  }, { workspace: 'w', role, ownerDisplayName: 'Sam Poe' }));

  it.tools = tools;
  it.toolsSheetOpen = true;
  await flush();
  const row = (id) => page.host.querySelector(`[data-tool="workspace-tools-${ id }"]`);

  return {
    ...page,
    it,
    badge: () => page.host.querySelector('[data-testid="dev-for-review-tools"]')?.getAttribute('badge'),
    words: (id) => [...row(id).querySelectorAll('button')].map((b) => b.textContent.trim()),
    text:  () => page.host.textContent,
    async press(id, label) {
      [...row(id).querySelectorAll('button')].find((b) => b.textContent.trim() === label).click();
      await flush();
    },
  };
}

const BROWSER = { kind: 'browser', running: true, ready: true, shared: true };

test('a tool that is not running is started from its row, and one that is starting can be stopped', async() => {
  const page = await sheet([BROWSER]);

  assert.deepEqual([page.words('action-storybook'), page.words('action-rancher')], [['Start'], ['Start']]);
  await page.press('action-storybook', 'Start');
  assert.deepEqual(calls, [['start', 'w', 'storybook', 90]]);
  assert.deepEqual(page.words('action-storybook'), ['Stop', 'Add 90 minutes'], 'nothing to open while it starts');
  await page.press('action-storybook', 'Stop');
  assert.deepEqual(calls.at(-1), ['stop', 'w', 'storybook']);
  assert.deepEqual(page.words('action-storybook'), ['Start']);
  page.unmount();
});

test('one that waits for room says its place where its state is, with its place\'s own button, and is not counted as running', async() => {
  const page = await sheet([BROWSER]);

  inLine = { id: 'q-1', kind: 'tool', what: 'Storybook for w', workspace: 'w', tool: 'storybook', place: 2, for: 'room', level: 'full', mayTakeOut: true };
  await page.press('action-storybook', 'Start');
  inLine = null;
  assert.match(page.host.querySelector('[data-testid="workspace-tools-row-storybook"]').textContent, /2nd in line/);
  assert.equal(page.host.querySelector('[data-tool="workspace-tools-action-storybook"]'), null, 'no Stop beside it');
  assert.equal(page.badge(), '');
  page.host.querySelector('[data-id="take-out"]').click();
  await flush(8);
  assert.deepEqual(calls.at(-1), ['line', 'take-out']);
  page.unmount();
});

test('one that no machine here has room for says that, and offers Make room where that can help', async() => {
  const stop = room.watchRoom();
  const refused = { running: true, ready: false, noRoom: true, detail: 'waiting for room on the node' };
  const page = await sheet([BROWSER, { kind: 'storybook', ...refused }, { kind: 'u-registry', label: 'Registry', ...refused }]);
  const said = (kind) => page.host.querySelector(`[data-testid="workspace-tools-line-${ kind }"]`)?.textContent.trim();

  assert.deepEqual([said('storybook'), said('u-registry')], ['There is no room for it right now.', 'There is no room for it right now.']);
  assert.deepEqual(page.words('action-storybook'), ['Stop', 'Add 90 minutes'], 'nothing here may be paused for it');
  room.push({ ...roomPreviewCapacity('full'), level: 'ok', reason: '' });
  await flush();
  assert.deepEqual(page.words('action-storybook'), ['Make room', 'Stop', 'Add 90 minutes'], 'whatever the level is: what runs has it all set aside');
  await page.press('action-storybook', 'Make room');
  assert.deepEqual([room.room.sheet.open, room.room.sheet.none, room.room.sheet.found], [true, 'Storybook', false]);
  assert.deepEqual(calls.filter(([name]) => name !== 'line'), []);
  page.it.tools = page.it.tools.map((tool) => (tool.kind === 'storybook' ? { ...tool, noRoom: undefined, detail: 'starting' } : tool));
  await flush();
  assert.equal(room.room.sheet.found, true, 'and the sheet hears that it has room');
  // Its time ran out, or it can't start for another reason: nothing is starting, so the sheet closes.
  for (const over of [{ running: false }, { problem: 'It keeps stopping as it starts.' }]) {
    const now = (as) => page.it.tools.map((tool) => (tool.kind === 'storybook' ? { kind: 'storybook', ...as } : tool));

    page.it.tools = now(refused);
    await flush();
    await page.press('action-storybook', 'Make room');
    assert.deepEqual([room.room.sheet.open, room.room.sheet.found], [true, false]);
    page.it.tools = now({ ...refused, noRoom: undefined, ...over });
    await flush();
    assert.deepEqual([room.room.sheet.open, room.room.sheet.found], [false, false]);
  }
  room.push({ level: 'ok', note: '' });
  stop?.();
  page.unmount();
});

test('one that can\'t start says why in our words, with the cluster\'s to hover; stopped, it says neither that nor that there is no room', async() => {
  const page = await sheet([
    { kind: 'storybook', running: true, ready: false, problem: 'It keeps stopping as it starts.', detail: 'CrashLoopBackOff: back-off 5m0s' },
    { kind: 'rancher', running: true, ready: false, noRoom: true, detail: 'waiting for room on the node' },
    { kind: 'u-notes', label: 'Notebook', running: true, ready: false, removing: true, noRoom: true },
  ]);
  const row = (kind) => page.host.querySelector(`[data-testid="workspace-tools-row-${ kind }"]`);
  const said = page.host.querySelector('[data-testid="workspace-tools-line-storybook"]');

  assert.deepEqual([said.textContent.trim(), said.getAttribute('title'), said.getAttribute('tone')], ['It keeps stopping as it starts.', 'CrashLoopBackOff: back-off 5m0s', 'error']);
  assert.equal(page.host.querySelector('[data-testid="workspace-tools-line-rancher"]').getAttribute('tone'), 'attention', 'no room is only a wait');
  assert.equal(page.host.querySelector('[data-testid="workspace-tools-line-u-notes"]'), null, 'one that is going away needs no room');
  await page.press('action-storybook', 'Stop');
  await page.press('action-rancher', 'Stop');
  assert.deepEqual(['storybook', 'rancher'].map((kind) => /Not running/.test(row(kind).textContent) && !/room|stopping/.test(row(kind).textContent)), [true, true]);
  page.unmount();
});

test('a running tool opens on its face, and is renewed or stopped from its caret', async() => {
  const page = await sheet([{ kind: 'rancher', running: true, ready: true, proxy: '/r/' }]);

  assert.deepEqual(page.words('action-rancher'), ['Open', 'Add 90 minutes', 'Stop']);
  await page.press('action-rancher', 'Open');
  await page.press('action-rancher', 'Add 90 minutes');
  assert.deepEqual([opened, calls], [['https://here.example/r/'], [['renew', 'w', 'rancher', 90]]]);
  page.unmount();
});

test('a person\'s own tool has a Stop, and keeps its name and its place once stopped', async() => {
  const page = await sheet([
    { kind: 'u-notes', label: 'Notebook', hookId: 'notes', userTool: true, running: true, ready: true, proxy: '/n/' },
    { kind: 'u-other', label: 'Other one', userTool: true, running: false },
  ]);

  assert.deepEqual(page.words('user-action-u-notes'), ['Open', 'Add 90 minutes', 'Logs', 'Stop']);
  await page.press('user-action-u-notes', 'Stop');
  assert.deepEqual(calls, [['stop', 'w', 'u-notes']]);
  assert.deepEqual(page.words('user-action-u-notes'), ['Start', 'Edit']);
  assert.ok(page.text().indexOf('Notebook') > 0 && page.text().indexOf('Notebook') < page.text().indexOf('Other one'), page.text());
  page.unmount();
});

test('a press that is refused says why in the sheet, until the next one', async() => {
  const page = await sheet([]);

  refuse = 'Two Ranchers are already running.';
  await page.press('action-rancher', 'Start');
  assert.equal(page.host.querySelector('[role="alert"]').textContent, refuse);
  assert.deepEqual(page.words('action-rancher'), ['Start']);
  refuse = '';
  await page.press('action-rancher', 'Start');
  assert.equal(page.host.querySelector('[role="alert"]'), null);
  page.unmount();
});

test('the link counts the running tools the sheet lists', async() => {
  const page = await sheet([BROWSER, { kind: 'rancher-master', running: true, ready: true, shared: true }]);

  assert.equal(page.badge(), '', 'what runs for everybody is not this workspace\'s');
  page.it.tools = [BROWSER, { kind: 'storybook', running: true, ready: true }, { kind: 'u-notes', running: true, ready: true }];
  await flush();
  assert.equal(page.badge(), '2');
  page.unmount();
});

test('an administrator is given a person\'s own tools to stop, and nothing dev-api would refuse', async() => {
  const page = await sheet([{ kind: 'storybook', running: true, ready: true, proxy: '/s/' }, { kind: 'u-notes', label: 'Notebook', running: true, ready: true }], 'admin');

  assert.equal(page.host.querySelectorAll('[data-tool]').length, 0);
  assert.match(page.text(), /Stop Sam Poe's Notebook…/);
  assert.equal(page.badge(), '1');
  page.unmount();
});

test('why a tool can\'t be opened has a line of its own under its state, at every width', async() => {
  const page = await sheet([{ kind: 'rancher', workspace: 'w', running: true, ready: true, shut: 'Only an administrator can open it for now.' }]);
  const why = page.host.querySelector('[data-testid="workspace-tools-shut-rancher"]');

  // A row's facts run on in one line, but for what stands in a stack (UiListRow).
  assert.equal(why.parentElement.getAttribute('data-stub'), 'Stack');
  assert.match(why.parentElement.textContent, /^\s*Running\s*Only an administrator can open it for now\.\s*$/);
  page.unmount();
});
