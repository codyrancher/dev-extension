// A Workbench being removed, or removed, offers no Assistant beside it (R19): its first rows delete the agents, and the
// panel stood there after the end with Ask on it and an agent "about to start".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '@vue/compiler-sfc';
import { Vue, compile, flush, mount, read } from './sfc-mount-rig.mjs';

const FILE = 'pages/DevShell.vue';

/** The shell's own rule over a removal and the panel, which toggles as the real one does. */
function shell({ removal = {}, open = false, conversations = false } = {}) {
  const source = read(FILE).replace(/^(import [^\n]*';) \/\/[^\n]*$/gm, '$1');
  const script = parse(source).descriptor.script.content;
  const names = [...script.matchAll(/^import\s+(?:(\w+)|\{([\s\S]*?)\})\s+from '[^']+';$/gm)].flatMap(([, one, many]) => (one ? [one] : many.split(',').map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean)));
  const it = { removal: Vue.reactive({ active: false, done: false, ...removal }), drawerLive: Vue.reactive({ open }), presses: 0 };
  const Shell = compile(FILE, {
    ...Object.fromEntries(names.map((n) => [n, Vue[n] || (() => () => undefined)])),
    require:          () => '',
    toggleAgentPanel: () => {
      it.presses++;
      it.drawerLive.open = !it.drawerLive.open;
    },
  }, source);

  mount(() => Vue.h({
    data:     () => ({ removal: it.removal, drawerLive: it.drawerLive, conversations }),
    computed: { assistantOverRemoval: Shell.computed.assistantOverRemoval },
    watch:    { assistantOverRemoval: Shell.watch.assistantOverRemoval },
    created() {
      it.vm = this;
    },
    render: () => null,
  }));

  return it;
}

test('the Assistant and a phone\'s conversations close as a removal starts, and stay closed beside its end', async() => {
  const it = shell({ open: true, conversations: true });

  await flush();
  assert.deepEqual([it.drawerLive.open, it.vm.conversations], [true, true], 'with no removal they are the person\'s');
  it.removal.active = true;
  await flush();
  assert.deepEqual([it.drawerLive.open, it.vm.conversations, it.presses], [false, false, 1]);

  it.removal.done = true;
  it.drawerLive.open = true;
  await flush();
  assert.equal(it.drawerLive.open, false, 'opened by its keys after the end, it closes again');
});

test('a page opened during a removal closes a panel already up, and one closed is not opened by it', async() => {
  const up = shell({ removal: { active: true }, open: true });

  await flush();
  assert.equal(up.drawerLive.open, false);

  const closed = shell({ removal: { active: true } });

  await flush();
  assert.deepEqual([closed.drawerLive.open, closed.presses], [false, 0]);
});
