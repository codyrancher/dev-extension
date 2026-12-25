// The shell of Workbench's agent on a machine (machine-agent.mjs): claude runs in this pod, and everything it would run
// with a shell comes here instead (CLAUDE_CODE_SHELL_PREFIX), as `machine-shell.mjs <socket> <text>`. A Bash command goes
// to the machine, over the socket agents-api holds for this one chat, so nothing here has a key, an address or a way to
// any other machine. What is the pod's own stays: Workbench's hooks (the `sh` beside the socket runs those itself), the
// hooks and MCP servers the person set up here, and a command that starts with `in-pod`.
//
// The socket takes `{ text | command, cwd }` as a line, then stdin; it answers frames of a letter, a length and bytes:
// `o` and `e` are output, `x` is the end, `{ code, cwd }`.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

/** `text`'s words as a POSIX shell splits them: each as written (`raw`) and as it reads it (`value`). */
export function shellWords(text) {
  const words = [];
  let raw = '';
  let value = '';

  for (let i = 0; i < text.length; i++) {
    const c = text[i];

    if (/\s/.test(c)) {
      raw && words.push({ raw, value });
      raw = value = '';
      continue;
    }
    if (c === '\'') {
      const end = text.indexOf('\'', i + 1);
      const stop = end < 0 ? text.length : end;

      value += text.slice(i + 1, stop);
      raw += text.slice(i, stop + 1);
      i = stop;
      continue;
    }
    if (c === '"') {
      const from = i;

      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\' && /["\\$`\n]/.test(text[i + 1] || '')) {
          i++;
          value += text[i] === '\n' ? '' : text[i];
        } else {
          value += text[i];
        }
      }
      raw += text.slice(from, i + 1);
      continue;
    }
    if (c === '\\' && i + 1 < text.length) {
      i++;
      value += text[i] === '\n' ? '' : text[i];
      raw += c + text[i];
      continue;
    }
    raw += c;
    value += c;
  }
  raw && words.push({ raw, value });

  return words;
}

/**
 * The command in what claude's Bash tool hands its shell, `{ command, cwdFile }`, or null for anything else. claude wraps
 * it: `<what sets its own shell up> && eval '<command>' < /dev/null && pwd -P >| <file>`, and reads where the command
 * ended from the file. The command is one quoted word, so the last bare `eval` is the one before it.
 */
export function bashCommand(text) {
  const words = shellWords(String(text || ''));
  const at = words.findLastIndex((w) => w.raw === 'eval');
  const tail = at < 0 ? [] : words.slice(at + 2).map((w) => w.value);
  const out = tail.indexOf('>|');

  return out > 1 && words[at + 1] && tail.slice(out - 2, out).join(' ') === 'pwd -P' && tail[out + 1]
    ? { command: words[at + 1].value, cwdFile: tail[out + 1] } : null;
}

/**
 * Whether the person set `text` up in this pod, as a hook or an MCP server of their own or a plugin's, rather than the
 * machine's files having it.
 */
export function podsOwn(text, home = os.homedir(), env = process.env) {
  if (env.CLAUDE_PLUGIN_ROOT) {
    return true;
  }
  const read = (file) => {
    try {
      return fs.readFileSync(`${ home }/${ file }`, 'utf8');
    } catch {
      return '';
    }
  };
  const said = JSON.stringify(text);

  if (read('.claude/settings.json').includes(said)) {
    return true;
  }
  try {
    return Object.values(JSON.parse(read('.claude.json')).mcpServers || {}).some((s) => [s.command, ...(s.args || [])].join(' ') === shellWords(text).map((w) => w.value).join(' '));
  } catch {
    return false;
  }
}

/** Run here, in the pod, with this process's own stdio. */
function inPod(text, cwd) {
  const child = spawn('/bin/bash', ['-c', text], { stdio: 'inherit', ...(cwd ? { cwd } : {}) });

  child.on('error', (e) => {
    console.error(e.message);
    process.exitCode = 127;
  });
  child.on('exit', (code, signal) => {
    process.exitCode = code ?? 128 + (os.constants.signals[signal] || 0);
  });
}

function onMachine(path, asked, cwdFile) {
  const sock = net.connect(path);
  let held = Buffer.alloc(0);
  let ended = false;

  // Asked by its path, not by a stat of it: the folder may be waiting for the connection to come back.
  sock.write(`${ JSON.stringify({ ...asked, cwd: process.cwd() }) }\n`);
  asked.command === undefined && process.stdin.pipe(sock);
  sock.on('data', (d) => {
    held = Buffer.concat([held, d]);
    while (held.length >= 5 && held.length >= 5 + held.readUInt32BE(1)) {
      const kind = String.fromCharCode(held[0]);
      const body = held.subarray(5, 5 + held.readUInt32BE(1));

      held = held.subarray(5 + body.length);
      if (kind === 'x') {
        const { code, cwd } = JSON.parse(body);

        ended = true;
        cwd && cwdFile && fs.writeFileSync(cwdFile, `${ cwd }\n`);
        process.exitCode = code;
        process.stdin.unref?.();
        sock.destroy();
      } else {
        (kind === 'e' ? process.stderr : process.stdout).write(Buffer.from(body));
      }
    }
  });
  sock.on('error', () => {});
  sock.on('close', () => {
    if (!ended) {
      console.error('Workbench let go of this chat\'s machine while the command ran. Run it again.');
      process.exitCode = 255;
    }
  });
}

function main([path, ...rest]) {
  const text = rest.join(' ');
  const bash = bashCommand(text);
  const pod = bash && /^\s*in-pod\s+([\s\S]+)$/.exec(bash.command)?.[1];

  if (pod || (!bash && podsOwn(text))) {
    return inPod(pod || text, pod ? ['/workspace/conversations', os.homedir()].find((dir) => fs.existsSync(dir)) : '');
  }

  return onMachine(path, bash ? { command: bash.command } : { text }, bash?.cwdFile);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
