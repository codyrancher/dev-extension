// P1, C1: the page knows a conversation's adapter from the moment it is made.
//
// dev-api's `POST /conversations` answer names the adapter agents-api wrote at birth. This tab keeps it
// (conversationLaunch), so the terminal opens a structured chat as a chat on its first frame, before the listing has
// its row, and never draws the Chat/Terminal switch only to take it away (M8). The sign-in conversation is the one
// that asks for a terminal (P-20).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

function cut(text, head, end) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } not found`);

  return text.slice(start, text.indexOf(end, start) + end.length);
}

async function tsModule(name, parts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `chat-p1-${ name }-`));
  const file = path.join(dir, 'rig.ts');

  fs.writeFileSync(file, parts.join('\n'));
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** conversations.ts's launch memory and createConversation, with dev-api's answer given by the test. */
async function launchRig() {
  const src = read('conversations.ts');

  return tsModule('launch', [
    `import { LAUNCH_CLIS, launchOptionsOf } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'launch-options.mjs')).href) };`,
    'type Json = any; type ConversationLaunch = any; type ConversationAsk = any;',
    'export const asked: any[] = [];',
    'export let answer: any = null;',
    'export const answerWith = (a: any) => { answer = a; };',
    'const conversationApi = async(route: string, init: any) => { asked.push({ route, body: JSON.parse(init.body) }); return answer; };',
    'const locationSlug = (x: string) => x;',
    'const isConversationId = (id: string) => /^[a-z0-9-]+$/.test(id);',
    'const CONVERSATION_CALL_MS = 1;',
    'const noteChatStart = () => null;',
    cut(src, 'const ADAPTERS = ', ';\n'),
    cut(src, 'const adapterOf = ', ';\n'),
    cut(src, 'const launchesMade = ', ';\n'),
    cut(src, 'export function conversationLaunch(', '\n}\n'),
    cut(src, 'export async function createConversation(', '\n}\n'),
  ]);
}

test('conversationLaunch has dev-api\'s adapter before the listing has the row, and the row\'s once it has', async() => {
  const mod = await launchRig();

  mod.answerWith({
    id: 'p-fake-1', title: 'FAKE', cli: 'agy', started: false, adapter: 'acp'
  });
  await mod.createConversation({ title: 'FAKE', cli: 'agy' });
  assert.equal(mod.conversationLaunch('p-fake-1')?.adapter, 'acp', 'from the create answer, no listing yet');
  assert.equal(mod.conversationLaunch('p-fake-1', { id: 'p-fake-1', born: new Date().toISOString() })?.adapter, 'acp', 'a row that names none leaves it');
  assert.equal(mod.conversationLaunch('p-fake-1', { id: 'p-fake-1', adapter: 'stream-json', launch: { cli: 'agy' } })?.adapter, 'stream-json', 'the row first');

  mod.answerWith({
    id: 'p-fake-2', title: 'FAKE', cli: 'claude', started: false, adapter: 'bogus'
  });
  await mod.createConversation({ title: 'FAKE' });
  assert.equal(mod.conversationLaunch('p-fake-2')?.adapter, '', 'only an adapter agents-api writes');

  // An id ended and handed out again is another conversation: what this tab made is not its adapter.
  assert.equal(mod.conversationLaunch('p-fake-1', { id: 'p-fake-1', born: new Date(Date.now() + 600_000).toISOString(), launch: { cli: 'agy' } })?.adapter, '');
});

test('the sign-in conversation asks for a terminal, whatever Settings say (P-20)', () => {
  const signin = read('agent-signin.ts');

  assert.match(signin, /createConversation\(\{\n\s+title: cli === 'agy' \? SIGNIN_TITLE_AGY : SIGNIN_TITLE, cli, by: 'panel', start: false, adapter: 'tmux',\n/);
  assert.match(read('conversations.ts'), /adapter\?: 'tmux';\n\}/, 'and that is all the page may ask for');
});

test('PodTerminal has the adapter in data(), before any await, and opens a structured chat as a chat', async() => {
  const term = read('components/PodTerminal.vue');
  const data = cut(term, '  data() {', '    return {\n');
  // data()'s first lines, run as they are: what the component has on its first render.
  const born = (launch) => new Function('conversationLaunch', 'conversationMachine', `${ data.replace(/^ {2}data\(\) \{/, '').replace(/ {4}return \{\n$/, '') }; return structured;`).call({ session: 'p-fake-1' }, () => launch, () => '');

  assert.equal(born({ adapter: 'acp' }), 'acp');
  assert.equal(born({ adapter: 'stream-json' }), 'stream-json');
  assert.equal(born({ adapter: 'tmux' }), '');
  assert.equal(born(null), '');
  assert.match(term, /prefAdapter: structured,/);
  assert.match(term, /view: {9}this\.socketUrl \? 'terminal' : \(structured \? 'chat' : rememberedView\(this\.session\)\),/);
  assert.ok(term.indexOf('const born = conversationLaunch(this.session)?.adapter;') < term.indexOf('await heardConversations()'), 'before the listing is read');
});

test('PodTerminal hands the adapter to ChatPane, which gives it to the conversation as its source\'s', () => {
  const term = read('components/PodTerminal.vue');
  const pane = read('components/ChatPane.vue');
  const tag = cut(term, '<ChatPane', '>');

  assert.match(tag, /:adapter="prefAdapter"/);
  assert.match(pane, /adapter: {3}\{ type: String, default: '' \},/);
  assert.match(pane, /adapter: {3}props\.adapter === 'acp' \|\| props\.adapter === 'stream-json' \? props\.adapter : undefined,/);
});

test('the conversation starts on its host\'s adapter: ChatPane\'s first adapter event is never tmux for a structured chat', async() => {
  const src = read('chat-conversation.ts');
  const mod = await tsModule('start', [
    'const ref = <T>(value: T) => ({ value });',
    'export const from = ref<any>({ adapter: "stream-json" });',
    cut(src, '  function adapterAtStart(', '\n  }\n'),
    cut(src, '  const adapterMode = ref', ';\n'),
    'export { adapterMode };',
  ]);

  assert.equal(mod.adapterMode.value, 'stream-json');
  // ChatPane emits the mode at once (immediate watch), which PodTerminal's onChatAdapter takes as the truth.
  assert.match(read('components/ChatPane.vue'), /watch\(\[conversation\.adapterMode, \(\) => conversation\.state\.value\?\.terminal\], \(\[m, inTerminal\]\) => \{\n\s+emit\('adapter', m \|\| 'tmux', inTerminal\);\n\s+\}, \{ immediate: true \}\);/);
});
