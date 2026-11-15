// Pack pkg/dev-extension/seed/ into seed.generated.ts.
//
// The agent pod is made from nothing by the extension when it loads - a ConfigMap of these files
// and a Deployment running stock node over them - so the files have to travel inside the bundle.
// They are real files under `seed/` rather than strings in a .ts, so they are linted, diffed and
// read like the scripts they are; this bakes them.
//
//   node scripts/gen-seed.mjs
//
// The generated file is committed, so ordinary builds never run this.
//
// Why this script exists at all: it did not, and the two copies drifted. `seed/shell.sh` and the
// `shell.sh` inside `seed.generated.ts` are the same script, and with nothing to regenerate from
// the only way to change the pod was to edit both by hand and hope - which is why changing a pane
// was written down as "blocked on another repository". It is not: the source is here, the
// artifact is here, and this is the fifteen lines between them. Its sibling generators are
// gen-agent-seed.mjs and gen-dev-api.mjs, which do the same for their own artifacts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SEED = path.join(here, '..', 'pkg', 'dev-extension', 'seed');
const PKG = path.join(here, '..', 'pkg', 'dev-extension');
/**
 * Modules the browser and the pod both run, copied into /seed by this script. Three are agents-api's
 * `/conversations` (agent-conversations.mjs) and the two it imports: the one copy of the agent-state
 * rules and the conversation id's grammar, each with no imports of its own. pane-fork.mjs is a
 * fork's copy, which agents-api runs since step A4b (`POST /conversations/fork`), and pane-send.mjs
 * is typing into a pane and waiting for one to come up, which it runs since step A5a. Since step A5b
 * agents-api serves a conversation's terminal on a WebSocket: dev-api's framing (ws-frame.mjs, from
 * dev-api/, which /seed holds flat as `ws-frame.mjs`) and what the page, dev-api and agents-api agree
 * a terminal's socket says (terminal-socket.mjs). Since step A5c it pushes an open chat on one too:
 * what that socket says (chat-socket.mjs), and the chat's frames taken apart (chat-frames.mjs), which
 * it reads to follow the offsets and to send only a read that says something new.
 */
const SHARED = ['chat-read.mjs', 'chat-frames.mjs', 'chat-socket.mjs', 'agent-reads.mjs', 'agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs', 'terminal-socket.mjs', 'dev-api/ws-frame.mjs', 'pane-fork.mjs', 'pane-send.mjs'];
const OUT = path.join(here, '..', 'pkg', 'dev-extension', 'seed.generated.ts');

// shell.sh un-flattens skill directories with the separator this product's pods use. The token
// is in the source so the script reads as what it is, and is filled here so the pod gets a
// literal. A leftover token is an error rather than a file that half works: see below.
const SUBSTITUTIONS = { __PATH_SEPARATOR__: '__' };

function podFile(file) {
  let contents = fs.readFileSync(file, 'utf8');

  for (const [token, value] of Object.entries(SUBSTITUTIONS)) {
    contents = contents.split(token).join(value);
  }

  const leftover = contents.match(/__[A-Z_]+__/);

  if (leftover) {
    throw new Error(`${ path.basename(file) } still has ${ leftover[0] } in it; add it to SUBSTITUTIONS.`);
  }

  return contents;
}

/**
 * Every file of the seed, by the name the pod knows it as.
 *
 * `seed/agent/boot.sh` is the pod's `boot.sh`: the directory is how this repository keeps the
 * agent pod's own files apart from the ones every pane shares, and the pod has one flat /seed.
 * A name that appears in both places is a mistake rather than a merge, so it is refused.
 */
function files() {
  const found = {};

  const take = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        take(full);
        continue;
      }
      if (found[entry.name]) {
        throw new Error(`Two files are called ${ entry.name }; /seed is flat, so one would win silently.`);
      }
      found[entry.name] = podFile(full);
    }
  };

  take(SEED);

  /*
   * And the modules the pod shares with the browser, which do not live under seed/.
   *
   * `chat-read.mjs` builds the one read a chat makes. The browser imports it directly and the
   * pod's state service runs it, and the whole reason it is a module rather than two copies of
   * a hundred lines of shell is that two copies drift. Copying it in here rather than keeping a
   * second file under seed/ is the same decision for the same reason: there is one of it, and
   * this is a build step, so it cannot be edited in one place and forgotten in the other.
   */
  for (const shared of SHARED) {
    const name = path.basename(shared);

    if (found[name]) {
      throw new Error(`${ name } is both a seed file and a shared module; /seed is flat, so one would win silently.`);
    }
    found[name] = podFile(path.join(PKG, shared));
  }

  return Object.fromEntries(Object.entries(found).sort(([a], [b]) => a.localeCompare(b)));
}

const body = Object.entries(files())
  .map(([name, contents]) => `  ${ JSON.stringify(name) }: ${ JSON.stringify(contents) },`)
  .join('\n');

const generated = [
  '/* eslint-disable */',
  '// Generated by scripts/gen-seed.mjs from pkg/dev-extension/seed. Do not edit.',
  'export const AGENT_FILES: Record<string, string> = {',
  body,
  '};',
  '',
].join('\n');

// `--check` writes nothing and fails when the committed file is not what this would write.
if (process.argv.includes('--check')) {
  process.exit(fs.readFileSync(OUT, 'utf8') === generated ? 0 : 1);
}
fs.writeFileSync(OUT, generated);

console.log(`seed: ${ Object.keys(files()).length } files -> ${ path.relative(path.join(here, '..'), OUT) }`); // eslint-disable-line no-console
