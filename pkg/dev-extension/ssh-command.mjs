// What the person types to add a machine: the ssh command they already use (`ssh dev@home-server -p 2222`), or just
// `dev@home-server`, as VS Code's Remote Explorer takes it. Read here into an address, a user and a port, and a name made
// from it, so nothing is asked twice. Pure, for node tests and for the page.
//
// Only what says where the machine is gets used. Workbench signs in with its own key or a password (dev-api/machines.mjs),
// so `-i` and the rest are read past; a jump host is refused, since it is the only way in and Workbench cannot use one.

/** ssh's options that take a value, so the word after one is never read as the machine. */
const TAKES_VALUE = new Set('BbcDEeFIiJLlmOoPpQRSWw');
/** As dev-api checks them (dev-api/machines.mjs, MACHINES_HOST and MACHINES_USER). */
const HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7})$/;
const USER = /^[A-Za-z_](?:[A-Za-z0-9_. @\\-]{0,62}[A-Za-z0-9_.-])?$/;

export const SSH_COMMAND_EXAMPLE = 'ssh dev@home-server';

/** The words of a command line, each as typed (`raw`) and as the shell hands it on (`value`, its quotes gone). */
function wordsOf(text) {
  return [...String(text || '').matchAll(/(?:"[^"]*"|'[^']*'|[^\s"']|["'])+/g)]
    .map(([raw]) => ({ raw, value: raw.replace(/"([^"]*)"|'([^']*)'/g, (all, a, b) => a ?? b) }));
}

/** `[user@]host[:port]`, an address in brackets, or `ssh://` before either. */
function destination(text) {
  const rest = text.replace(/^ssh:\/\//i, '').replace(/\/$/, '');
  const at = rest.lastIndexOf('@');
  const place = rest.slice(at + 1);
  const [, bracketed, , plain, port] = /^(?:\[([^\]]*)\](:(?=\d+$))?|([^:]*)(?::(?=\d+$))?)(\d+)?$/.exec(place) || [];

  // An IPv6 address has colons of its own, so only a bracketed one can have a port after it.
  return { user: at < 0 ? '' : rest.slice(0, at), host: bracketed ?? plain ?? place, port: port || '' };
}

/**
 * The command as `{ host, user, port, command, error }`. `error` is what to put right, in a sentence, or ''. `command` is
 * the ssh command that reaches the machine as the person does, their own options kept, without anything it would run
 * there: what the key line is added with (sshAddKeyCommand).
 */
export function sshCommand(text) {
  const words = wordsOf(text);
  const typed = /^(?:.*[\\/])?ssh(?:\.exe)?$/i.test(words[0]?.value || '');
  const kept = [];
  const given = {
    host: '', user: '', port: '', jump: false,
  };
  let where = null;

  for (let i = typed ? 1 : 0; i < words.length; i++) {
    const { raw, value } = words[i];

    if (!/^-./.test(value)) {
      if (where) {
        // What it would run there: not part of reaching it.
        break;
      }
      where = { ...destination(value), raw };
      kept.push(raw);
      continue;
    }
    kept.push(raw);
    for (let at = 1; at < value.length; at++) {
      if (!TAKES_VALUE.has(value[at])) {
        continue;
      }
      const next = value.slice(at + 1) || words[++i]?.value || '';

      value.slice(at + 1) || (words[i] && kept.push(words[i].raw));
      const [, key, set] = value[at] === 'o' ? /^\s*(\w+)\s*(?:=|\s)\s*(.*?)\s*$/.exec(next) || [] : [];
      const option = key ? key.toLowerCase() : { p: 'port', l: 'user', J: 'proxyjump' }[value[at]];
      const said = key ? set : next;

      if (option === 'port' || option === 'user') {
        given[option] ||= said;
      } else if (option === 'hostname') {
        given.host ||= said;
      } else if (/^proxy(jump|command)$/.test(option || '') && !/^none$/i.test(said)) {
        given.jump = true;
      }
      break;
    }
  }
  // As ssh has it: what the destination says is over an option's for the user, and an option's port over none.
  const host = given.host || where?.host || '';
  const user = where?.user || given.user;
  const portSaid = given.port || where?.port || '22';
  const port = Number(portSaid);
  let error = '';

  if (!where) {
    error = `Type how you connect to it, such as ${ SSH_COMMAND_EXAMPLE }.`;
  } else if (given.jump) {
    error = 'Workbench connects straight to a machine, so it cannot use a jump host.';
  } else if (!HOST.test(host) || host.length > 253) {
    error = `"${ host.slice(0, 80) }" is not an address.`;
  } else if (!user) {
    error = `Add the user to sign in as, such as dev@${ host }.`;
  } else if (!USER.test(user)) {
    error = `"${ user.slice(0, 40) }" is not a user name.`;
  } else if (!/^\d+$/.test(portSaid) || port < 1 || port > 65535) {
    error = 'Use a port from 1 to 65535.';
  }

  return {
    host, user, port, error, command: error ? '' : (typed && !where.port ? ['ssh', ...kept].join(' ') : sshCommandFor({ host, user, port })),
  };
}

/** The plain command for a machine already added: `ssh dev@home-server`, with `-p` only for a port that is not 22. */
export function sshCommandFor({ host, user, port }) {
  const to = `${ user }@${ host }`;

  // In double quotes where a shell would read a space or a backslash as its own: cmd and PowerShell take no others alike.
  return `ssh ${ (Number(port) || 22) === 22 ? '' : `-p ${ Number(port) } ` }${ /[ \\]/.test(to) ? `"${ to }"` : to }`;
}

/**
 * One command that adds `publicKey` to the machine's authorized_keys, run wherever the person already signs in from. A
 * line break goes first, since a file whose last line has none would join the two keys and lose both.
 */
export function sshAddKeyCommand(command, publicKey) {
  return `${ command } "umask 077; mkdir -p ~/.ssh; printf '\\n%s\\n' '${ publicKey }' >> ~/.ssh/authorized_keys"`;
}

/**
 * The same for a Windows machine, run on it in PowerShell as an administrator: sshd reads an administrator's keys from
 * one file, and only while nobody but Administrators and SYSTEM, named here by their SIDs, may write it.
 */
export function windowsAddKeyCommand(publicKey) {
  return `$f = "$env:ProgramData\\ssh\\administrators_authorized_keys"; Add-Content $f "\`n${ publicKey }"; icacls $f /inheritance:r /grant "*S-1-5-32-544:F" "*S-1-5-18:F"`;
}

/** Whether a refusal's `methods` (`publickey,password`) has one a password answers. Nothing said is taken as yes: asking is how to find out. */
export function sshTakesPassword(methods) {
  return !methods || /\b(password|keyboard-interactive)\b/.test(methods);
}

/** `base` when no name in `taken` is it, else `base-2`, `base-3` and on, kept within `max` characters. */
export function freeName(base, taken = [], max = 63) {
  const used = new Set(taken);

  for (let n = 1; ; n++) {
    const end = n > 1 ? `-${ n }` : '';
    const name = `${ base.slice(0, max - end.length).replace(/[-.]+$/, '') }${ end }`;

    if (!used.has(name)) {
      return name;
    }
  }
}

/** A machine's name from its address: a host's first label (`home.example.com` is `home`), an IP address whole. '' for none. */
export function machineNameFrom(host, taken = []) {
  const text = String(host || '');
  const base = /^[\d.]+$/.test(text) ? text : text.includes(':') ? `ip-${ text.replace(/:+/g, '-').replace(/^-|-$/g, '') }` : text.split('.')[0];

  return base ? freeName(base, taken) : '';
}

/** A workspace's name from its folder's (`~/Home Server` is `home-server`), `fallback`'s when the folder has none to give. */
export function folderWorkspaceName(folder, fallback, taken = []) {
  const slug = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const last = String(folder || '').replace(/\/+$/, '').split('/').pop();

  return freeName(slug(last === '~' ? '' : last) || slug(fallback) || 'folder', taken, 40);
}
