// chat-turns.ts over Vue's own reactivity and its real .mjs modules: what a conversation draws of a transcript. Markdown
// is left as it was written, so that a test reads the words.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = (file) => pathToFileURL(path.join(PKG, file)).href;
const VUE = import.meta.resolve('vue');

/** Every call worked out since a test last emptied it, by its id. */
export const worked = globalThis.__chatTurnsWorked = [];

const STAND_INS = [
  'export const renderPlain = (t) => t; export const renderMarkdown = (t) => t; export const linkPaths = (h) => h;',
  'export const agentsFrom = () => []; export const noteFrom = () => null;',
  `import { canonicalTool as canonical } from ${ JSON.stringify(url('chat-format.mjs')) };`,
  `export { turnBlocks } from ${ JSON.stringify(url('chat-format.mjs')) };`,
  'export const canonicalTool = (call) => { globalThis.__chatTurnsWorked.push(call.id); return canonical(call); };',
].join('\n');

let loaded = null;

async function load() {
  if (loaded) {
    return loaded;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-turns-'));
  const standIns = path.join(dir, 'stand-ins.mjs');
  const at = (from) => (from === 'vue' ? VUE : (/^\.\/chat(-format\.mjs)?$/.test(from) ? pathToFileURL(standIns).href : url(from)));
  const source = fs.readFileSync(path.join(PKG, 'chat-turns.ts'), 'utf8')
    .replace(/^import\s+(type\s+)?([\s\S]*?)\s+from\s+'([^']+)';$/gm, (all, typeOnly, what, from) => (typeOnly ? '' : `import ${ what } from ${ JSON.stringify(at(from)) };`));

  fs.writeFileSync(standIns, STAND_INS);
  fs.writeFileSync(path.join(dir, 'chat-turns.ts'), source);
  try {
    loaded = { mod: await import(pathToFileURL(path.join(dir, 'chat-turns.ts')).href), vue: await import(VUE) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return loaded;
}

/** What useChatTurns gives for these messages, with the refs it reads beside it for a test to change. `ask` answers in place of the conversation. */
export async function turnsRig(messages, {
  asks = {}, dialog = null, agent = 'Claude', ask = {},
} = {}) {
  const { mod, vue: { computed, ref, shallowRef } } = await load();
  const chat = {
    cli:           computed(() => (agent === 'Claude' ? 'claude' : 'agy')),
    messages:      shallowRef(messages),
    state:         ref({}),
    pane:          ref({ dialog }),
    clock:         ref(0),
    pending:       ref([]),
    sentTexts:     ref([]),
    echoes:        ref([]),
    asks:          ref(asks),
    thumbs:        ref({}),
    entries:       shallowRef([]),
    hook:          ref(null),
    tails:         ref({}),
    sentSubagents: ref(null),
    view:          ref('main'),
    sub:           shallowRef({ messages: [] }),
  };

  return {
    chat,
    ...mod.useChatTurns(chat, {
      line: ref(null), kept: ref([]), agentWord: () => agent, when: (iso) => iso, hiddenByTurn: () => false, waitsOnWake: () => false, ...ask,
    }),
  };
}

/** Each turn as drawn for `messages`, with what this page chose (`asks`) and the card that is up (`dialog`). */
export const turnsOf = async(messages, more) => (await turnsRig(messages, more)).turns.value;
