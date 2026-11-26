#!/usr/bin/env node
// Is the chat still reading claude right? Run after a claude update, before anyone meets it.
//
//   node scripts/chat-verify.mjs                      the fixtures: every screen and transcript the chat
//                                                     reads, as tests/fixtures/claude/verify.mjs expects
//   node scripts/chat-verify.mjs --binary <claude>    and every word the readers key on is still in that
//                                                     binary (an update that drops one changed a format)
//   node scripts/chat-verify.mjs --live [--binary <claude>]
//                                                     and a throw-away claude, on a private tmux socket with
//                                                     an empty HOME, drawn through the screens it shows
//                                                     without a login: the trust dialog, the composer, the
//                                                     login method select - each read, and answered, the
//                                                     way the chat would
//
// The agent pod follows the `latest` channel and updates itself every few days; 2.1.328 moved slash
// commands into `system/local_command` lines and dropped the review screen's "Ready to submit your
// answers?", and the chat stopped showing the one and recognising the other with nothing failing.
// This is what fails now. It never touches a conversation's pane: --live starts its own claude, on a
// socket of its own, in a directory of its own, and removes all of it.
//
// Exits 1 when anything is off, and says what.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = path.join(ROOT, 'pkg/dev-extension');
const verify = await import(path.join(PKG, 'tests/fixtures/claude/verify.mjs'));
const {
  screenDialog, choiceKeys, paneHasComposer, highlighted,
} = await import(path.join(PKG, 'chat-dialog.mjs'));

const args = process.argv.slice(2);
const at = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] || '' : '');
const failures = [];
const say = (line) => process.stdout.write(`${ line }\n`);

// ── The fixtures ─────────────────────────────────────────────────────────────────────────────

const screens = verify.verifyScreens();
const transcripts = verify.verifyTranscripts();
const unpinned = verify.unpinnedStrings();

say(`fixtures: ${ Object.keys(verify.SCREENS).length } screens, ${ Object.keys(verify.TRANSCRIPTS).length } transcripts, ${ verify.CLI_STRINGS.length } keyed words`);
failures.push(...screens, ...transcripts, ...unpinned.map((s) => `"${ s }" is keyed on and pinned by no fixture`));

// ── The binary ───────────────────────────────────────────────────────────────────────────────

const installed = () => {
  const link = path.join(process.env.HOME || '', '.local/bin/claude');

  try {
    return fs.realpathSync(link);
  } catch {
    return '';
  }
};
const binary = at('--binary') || (args.includes('--live') ? installed() : '');

if (args.includes('--binary') || (args.includes('--live') && binary)) {
  if (!binary || !fs.existsSync(binary)) {
    failures.push(`no claude binary at ${ binary || '(none given)' }`);
  } else {
    const bytes = fs.readFileSync(binary);
    const missing = verify.CLI_STRINGS.filter((s) => bytes.indexOf(Buffer.from(s, 'utf8')) < 0);
    const version = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: 20_000 }).stdout.trim();

    say(`binary: ${ binary } (${ version || 'version unknown' }): ${ verify.CLI_STRINGS.length - missing.length } of ${ verify.CLI_STRINGS.length } keyed words present`);
    failures.push(...missing.map((s) => `the binary no longer has "${ s }": something the chat reads has changed`));
  }
}

// ── A throw-away claude ──────────────────────────────────────────────────────────────────────

if (args.includes('--live')) {
  live(binary || 'claude');
}

function live(claude) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-verify-'));
  const socket = `chat-verify-${ process.pid }`;
  const tmux = (...a) => spawnSync('tmux', ['-L', socket, ...a], { encoding: 'utf8' });
  const screen = () => tmux('capture-pane', '-p', '-t', 'v').stdout || '';
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const until = (look, ms = 15_000) => {
    for (const end = Date.now() + ms; Date.now() < end; sleep(300)) {
      const text = screen();

      if (look(text)) {
        return text;
      }
    }

    return '';
  };
  const check = (ok, what) => {
    say(`  ${ ok ? 'ok ' : 'FAIL' } ${ what }`);
    if (!ok) {
      failures.push(`live: ${ what }`);
    }
  };

  fs.mkdirSync(path.join(dir, 'home/.claude'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'project'));
  // Onboarding done (as claude-defaults.mjs makes it), the renderer the pod forces, no login.
  fs.writeFileSync(path.join(dir, 'home/.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark' }));
  fs.writeFileSync(path.join(dir, 'home/.claude/settings.json'), JSON.stringify({ tui: 'fullscreen' }));
  say(`live: ${ claude } in ${ dir }, tmux -L ${ socket }`);
  try {
    tmux('new-session', '-d', '-s', 'v', '-x', '100', '-y', '30', '-c', path.join(dir, 'project'),
      `env -i HOME=${ dir }/home PATH=/usr/local/bin:/usr/bin:/bin TERM=xterm-256color ${ claude }`);
    // Read once it has stopped drawing: two reads alike, half a second apart. Keys sent to a dialog
    // still drawing are not all taken, and the Enter after them answered its first row, "No, exit".
    const stable = (look) => {
      let last = '';

      return until((t) => {
        const same = t === last && look(t);

        last = t;

        return same;
      }, 20_000);
    };
    const trust = stable((t) => screenDialog(t)?.type === 'trust');
    const dialog = trust && screenDialog(trust);

    check(!!dialog, 'the folder trust dialog is read as one, with no Notification behind it');
    if (dialog) {
      const yes = dialog.options.find((o) => /trust this folder/i.test(o.label));
      const keys = yes && choiceKeys(dialog, yes, trust);

      check(!!keys, `"Yes, I trust this folder" is a choice on screen (${ dialog.press })`);
      if (keys) {
        for (const k of keys.keys) {
          tmux('send-keys', '-t', 'v', k);
          sleep(200);
        }
        // Enter only once the highlight is on it, as the chat does (pressChoice).
        const landed = until((t) => highlighted(yes, t), 5000);

        check(!!landed, 'the highlight is on "Yes, I trust this folder" before Enter');
        if (landed && keys.then) {
          tmux('send-keys', '-t', 'v', keys.then);
        }
      }
    }
    const idle = until((t) => paneHasComposer(t));

    check(!!idle && !screenDialog(idle)?.blocking, 'the composer comes up after it, and nothing is read as a dialog');
    tmux('send-keys', '-t', 'v', '-l', '/login');
    sleep(400);
    tmux('send-keys', '-t', 'v', 'Enter');
    const login = stable((t) => screenDialog(t)?.type === 'login-method');

    check(!!login, 'the login method select is read as one');
    if (login) {
      const method = screenDialog(login);
      const keys = choiceKeys(method, method.options[2], login);

      check(keys?.keys?.[0] === '3' && keys.confirm, 'its third row is the digit 3, with Enter only if the dialog stays');
      tmux('send-keys', '-t', 'v', '3');
      sleep(1200);
      const after = screen();

      check(screenDialog(after)?.type !== 'login-method' || !/Select login method/.test(after), 'the digit alone took the choice: the select moved on without an Enter');
      tmux('send-keys', '-t', 'v', 'Escape');
      sleep(400);
      tmux('send-keys', '-t', 'v', 'Escape');
    }
  } finally {
    tmux('kill-server');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ── The answer ───────────────────────────────────────────────────────────────────────────────

if (failures.length) {
  say(`\n${ failures.length } problem${ failures.length === 1 ? '' : 's' }:`);
  failures.forEach((f) => say(`  - ${ f }`));
  process.exit(1);
}
say('\nall as expected');
