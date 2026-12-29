// How a test waits for a page that a rig runs for real (own-workspace-rig.mjs): for what the page draws and asks, and not
// for a time. How long a page takes to draw is the machine's: in a full suite six tests pressed or read one that wasn't
// drawn yet. Not a test file.
import { spawn } from 'node:child_process';

/**
 * The longest a page is waited for, all its waits together. What hasn't come by then goes to the console, which the page
 * rig keeps among the page's `errors`: a test that asserts there are none fails on it.
 */
const LIMIT_MS = 60_000;
const LOOK_MS = 40;
/**
 * So many looks in a row with nothing new asked or drawn, and a page is done with what it was at. In looks and not in time:
 * a computer that stood still for a second hasn't let the page work, and between two looks it does.
 */
const QUIET_LOOKS = 15;
/** One that never is quiet is taken as it is after so many. */
const RESTLESS_LOOKS = 125;

/**
 * In the test: `open(scenario)` runs `rig` over it in a child process, three at a time, since each is a whole page's code,
 * loaded and run. Answers what the rig printed. A regular expression in a scenario goes as its source.
 */
export function pageRigOpener(rig) {
  const slots = [Promise.resolve(), Promise.resolve(), Promise.resolve()];
  let next = 0;
  const load = (scenario) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', rig, JSON.stringify(scenario, (key, value) => (value instanceof RegExp ? value.source : value))], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (d) => {
      stdout += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      const line = stdout.split('\n').find((l) => l.startsWith('PAGE-RIG '));

      return line ? resolve(JSON.parse(line.slice('PAGE-RIG '.length))) : reject(new Error(`the rig printed nothing (exit ${ code }): ${ stderr.slice(-2000) }`));
    });
  });

  return (scenario) => {
    const at = next++ % slots.length;
    const page = slots[at].then(() => load(scenario));

    slots[at] = page.catch(() => {});

    return page;
  };
}

/**
 * In the rig: `found(find, what)` answers `find()` once it is something, and null when the limit is over. `settled(want)`
 * waits until the page has what is wanted and is quiet. Wanted are, each optional: `says` and `not` (what the page's text
 * matches now, and doesn't), `said` (what it matched at some time), `asked` ("POST /conversations") and `draws` (a test
 * id). `out` is the rig's own record, with its `calls` and `looks`.
 */
export function pageRigWaits({ window, out }) {
  const end = Date.now() + LIMIT_MS;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const text = () => String(window.document.body.textContent || '').replace(/\s+/g, ' ').trim();
  const has = ({ says, not, said, asked, draws }) => (!says || new RegExp(says).test(text()))
    && (!not || !new RegExp(not).test(text()))
    && (!said || out.looks.some((look) => new RegExp(said).test(look.text)))
    && (!asked || out.calls.some((call) => `${ call.method } ${ call.route }` === asked))
    && (!draws || !!window.document.querySelector(`[data-testid="${ draws }"]`));

  async function found(find, what) {
    for (;;) {
      const it = find();

      if (it) {
        return it;
      }
      if (Date.now() > end) {
        console.error(what);

        return null;
      }
      await sleep(LOOK_MS);
    }
  }

  async function quiet() {
    let was = '';

    for (let look = 0, same = 0; same < QUIET_LOOKS && look < RESTLESS_LOOKS; look++) {
      const now = `${ out.calls.length } ${ text() }`;

      same = now === was ? same + 1 : 0;
      was = now;
      await sleep(LOOK_MS);
    }
  }

  async function settled(want = {}) {
    do {
      if (!await found(() => has(want), `never came: ${ JSON.stringify(want) }`)) {
        return;
      }
      await quiet();
    } while (!has(want));
  }

  return { found, settled };
}
