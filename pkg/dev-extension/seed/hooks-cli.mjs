#!/usr/bin/env node
// `hooks` CLI helper shipped in /seed/hooks-cli.mjs (Live Hooks Phase 2, LH2.2; W-1..W-4, W-7).
// Invoked via `$HOME/.local/bin/hooks` in the person's agent pod and private hooks workspace.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const DEFAULT_API = 'http://dev-api.dev-system.svc.cluster.local:8080';

/** Parse CLI arguments into `{ cmd, positionals, flags }`. */
export function hooksCliParseArgs(argv) {
  const args = Array.isArray(argv) ? [...argv] : [];
  const cmd = args.shift() || 'help';
  const positionals = [];
  const flags = {};

  for (let i = 0; i < args.length; i++) {
    const a = args[i];

    if (a.startsWith('--')) {
      const eq = a.indexOf('=');

      if (eq > 2) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else if (a !== '--json' && i + 1 < args.length && !args[i + 1].startsWith('--')) {
        flags[a.slice(2)] = args[++i];
      } else {
        flags[a.slice(2)] = true;
      }
    } else {
      positionals.push(a);
    }
  }

  return { cmd, positionals, flags };
}

/** Usage text for `hooks help`. */
export function hooksCliUsage() {
  return [
    'Usage: hooks <command> [args]',
    '',
    'Commands:',
    '  list                                          List your hooks',
    '  get <id>                                      Show a hook source and metadata',
    '  put <id> --kind <nav|page|module|tool|chat> [opts] <file>',
    '                                                Validate and save a hook',
    '      --title <title>                           Required for page and chat hooks',
    '      --path <path>                             Required for page hooks',
    '      --sigil <sigil>                           Required for chat hooks',
    '      --description <text>                      Optional one-line description (<= 200 chars, any kind)',
    '      --context <text>                          Optional agent prompt snippet (<= 4 KiB, any kind)',
    '      --context-file <path>                     Read agent prompt snippet from file',
    '      --skill <text>                            Optional SKILL.md body (<= 16 KiB, any kind)',
    '      --skill-file <path>                       Read SKILL.md body from file',
    '      --inject-context <auto|manual>            Agent context/skill sharing mode (default: auto)',
    '      --api-version <n>                         Hook API version (default: 1)',
    '  context [id|sigil]                            Print active hook agent context (all or one hook)',
    '  enable <id> | on <id>                         Enable a hook',
    '  disable <id> | off <id>                       Disable a hook',
    '  versions <id>                                 List saved versions',
    '  restore <id> <version> | revert <id> <ver>    Restore an earlier version',
    '  status                                        Show runtime status summary',
    '  stock [path]                                  Inspect a stock Workbench route',
    '  delete <id>                                   Delete a hook',
    '  guide                                         Print HOOKS.md',
  ].join('\n');
}

/** Execute a `hooks` CLI command against `apiBase` using `fetchImpl`. */
export async function hooksCliRun(argv, {
  apiBase = process.env.DEV_PROOF_API || process.env.CLAUDE_HARNESS_API || process.env.DEV_API || DEFAULT_API,
  fetchImpl = globalThis.fetch,
  readFile = (p) => fs.readFileSync(p, 'utf8'),
  headers = {},
} = {}) {
  const { cmd, positionals, flags } = hooksCliParseArgs(argv);
  const base = String(apiBase).replace(/\/+$/, '');

  async function req(method, urlPath, body = undefined) {
    const init = {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    };
    const res = await fetchImpl(`${ base }${ urlPath }`, init);
    const text = await res.text();
    let json = null;

    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const msg = json?.error || json?.message || text || `HTTP ${ res.status }`;

      return { ok: false, status: res.status, error: msg, errors: json?.errors || [] };
    }

    return { ok: true, status: res.status, data: json ?? text };
  }

  switch (cmd) {
  case 'help':
  case '--help':
  case '-h':
    return { code: 0, stdout: `${ hooksCliUsage() }\n`, stderr: '' };

  case 'list': {
    const r = await req('GET', '/me/hooks');

    if (!r.ok) {
      return { code: 1, stdout: '', stderr: `${ r.error }\n` };
    }
    if (flags.json) {
      return { code: 0, stdout: `${ JSON.stringify(r.data, null, 2) }\n`, stderr: '' };
    }
    const rows = (r.data?.hooks || []).map((h) => {
      const state = h.meta?.enabled === false ? 'off' : (h.status?.state || 'on');

      return `${ h.id }\t${ h.meta?.kind || '' }\tv${ h.meta?.version || 1 }\t${ state }\t${ h.meta?.path || '-' }\t${ h.meta?.title || '' }`;
    });

    return { code: 0, stdout: rows.length ? `${ rows.join('\n') }\n` : 'No hooks.\n', stderr: '' };
  }

  case 'get': {
    const id = positionals[0];

    if (!id) {
      return { code: 2, stdout: '', stderr: 'Usage: hooks get <id>\n' };
    }
    const r = await req('GET', `/me/hooks/${ encodeURIComponent(id) }`);

    if (!r.ok) {
      return { code: 1, stdout: '', stderr: `${ r.error }\n` };
    }

    return {
      code:   0,
      stdout: flags.json ? `${ JSON.stringify(r.data, null, 2) }\n` : `${ r.data?.source ?? '' }`,
      stderr: '',
    };
  }

  case 'put': {
    const id = positionals[0];
    const file = positionals[1];

    if (!id || !file) {
      return { code: 2, stdout: '', stderr: 'Usage: hooks put <id> --kind <nav|page|module|tool|chat> [--title ...] [--path ...] [--sigil ...] <file>\n' };
    }
    const source = readFile(file);
    const kind = flags.kind || (file.endsWith('.vue') ? 'page' : (id === 'nav' ? 'nav' : 'module'));
    const contextVal = flags['context-file'] !== undefined
      ? readFile(String(flags['context-file']))
      : (flags.context !== undefined ? String(flags.context) : undefined);
    const skillVal = flags['skill-file'] !== undefined
      ? readFile(String(flags['skill-file']))
      : (flags.skill !== undefined ? String(flags.skill) : undefined);
    const body = {
      kind,
      source,
      ...(flags.title !== undefined ? { title: String(flags.title) } : {}),
      ...(flags.path !== undefined ? { path: String(flags.path) } : {}),
      ...(flags.sigil !== undefined ? { sigil: String(flags.sigil) } : {}),
      ...(flags.description !== undefined ? { description: String(flags.description) } : {}),
      ...(contextVal !== undefined ? { context: contextVal } : {}),
      ...(skillVal !== undefined ? { skill: skillVal } : {}),
      ...(flags['inject-context'] !== undefined ? { injectContext: String(flags['inject-context']) } : {}),
      ...(flags['api-version'] !== undefined ? { apiVersion: Number(flags['api-version']) || flags['api-version'] } : {}),
    };
    const r = await req('PUT', `/me/hooks/${ encodeURIComponent(id) }`, body);

    if (!r.ok) {
      const detail = r.errors?.length ? r.errors.join('\n') : r.error;

      return { code: 1, stdout: '', stderr: `${ detail }\n` };
    }

    return {
      code:   0,
      stdout: flags.json ? `${ JSON.stringify(r.data, null, 2) }\n` : `Saved ${ r.data.id } (v${ r.data.version }).\n`,
      stderr: '',
    };
  }

  case 'enable':
  case 'on': {
    const id = positionals[0];

    if (!id) {
      return { code: 2, stdout: '', stderr: `Usage: hooks ${ cmd } <id>\n` };
    }
    const r = await req('POST', `/me/hooks/${ encodeURIComponent(id) }/enable`);

    return r.ok
      ? { code: 0, stdout: `Enabled ${ id }.\n`, stderr: '' }
      : { code: 1, stdout: '', stderr: `${ r.error }\n` };
  }

  case 'disable':
  case 'off': {
    const id = positionals[0];

    if (!id) {
      return { code: 2, stdout: '', stderr: `Usage: hooks ${ cmd } <id>\n` };
    }
    const r = await req('POST', `/me/hooks/${ encodeURIComponent(id) }/disable`);

    return r.ok
      ? { code: 0, stdout: `Disabled ${ id }.\n`, stderr: '' }
      : { code: 1, stdout: '', stderr: `${ r.error }\n` };
  }

  case 'versions': {
    const id = positionals[0];

    if (!id) {
      return { code: 2, stdout: '', stderr: 'Usage: hooks versions <id>\n' };
    }
    const r = await req('GET', `/me/hooks/${ encodeURIComponent(id) }/versions`);

    if (!r.ok) {
      return { code: 1, stdout: '', stderr: `${ r.error }\n` };
    }
    if (flags.json) {
      return { code: 0, stdout: `${ JSON.stringify(r.data, null, 2) }\n`, stderr: '' };
    }
    const lines = (r.data?.versions || []).map((v) => `v${ v.version }\t${ v.savedAt || '' }${ v.lastWorking ? '\tlast-working' : '' }`);

    return { code: 0, stdout: lines.length ? `${ lines.join('\n') }\n` : 'No saved versions.\n', stderr: '' };
  }

  case 'restore':
  case 'revert': {
    const id = positionals[0];
    const version = Number(positionals[1]);

    if (!id || !Number.isInteger(version) || version < 1) {
      return { code: 2, stdout: '', stderr: `Usage: hooks ${ cmd } <id> <version>\n` };
    }
    const r = await req('POST', `/me/hooks/${ encodeURIComponent(id) }/restore`, { version });

    return r.ok
      ? { code: 0, stdout: `Restored ${ id } from v${ version } as v${ r.data.version }.\n`, stderr: '' }
      : { code: 1, stdout: '', stderr: `${ r.error }\n` };
  }

  case 'status': {
    const r = await req('GET', '/me/hooks/status');

    if (!r.ok) {
      return { code: 1, stdout: '', stderr: `${ r.error }\n` };
    }

    return { code: 0, stdout: `${ JSON.stringify(r.data, null, 2) }\n`, stderr: '' };
  }

  case 'stock': {
    const stockPath = positionals[0] || 'my-work';
    const r = await req('GET', `/hooks/stock/${ stockPath.replace(/^\/+|\/+$/g, '') }`);

    if (!r.ok) {
      return { code: 1, stdout: '', stderr: `${ r.error }\n` };
    }

    return {
      code:   0,
      stdout: flags.json ? `${ JSON.stringify(r.data, null, 2) }\n` : `${ r.data?.template || JSON.stringify(r.data, null, 2) }\n`,
      stderr: '',
    };
  }

  case 'delete': {
    const id = positionals[0];

    if (!id) {
      return { code: 2, stdout: '', stderr: 'Usage: hooks delete <id>\n' };
    }
    const r = await req('DELETE', `/me/hooks/${ encodeURIComponent(id) }`);

    return r.ok
      ? { code: 0, stdout: `Deleted ${ id }.\n`, stderr: '' }
      : { code: 1, stdout: '', stderr: `${ r.error }\n` };
  }

  case 'context': {
    const query = positionals[0] ? String(positionals[0]).trim() : '';
    const r = await req('GET', '/me/hooks/context');

    if (!r.ok) {
      return { code: 1, stdout: '', stderr: `${ r.error }\n` };
    }
    if (query) {
      const hit = (r.data?.hooks || []).find((h) => h.sigil === query || h.id === query);

      if (!hit) {
        return { code: 1, stdout: '', stderr: `No active hook with id or sigil "${ query }".\n` };
      }
      if (flags.json) {
        return { code: 0, stdout: `${ JSON.stringify(hit, null, 2) }\n`, stderr: '' };
      }
      const isChat = hit.kind === 'chat' || (!hit.kind && Boolean(hit.sigil));
      const heading = isChat
        ? `## \`workbench:${ hit.sigil }\` — ${ hit.title || hit.sigil }`
        : `## ${ hit.title || hit.id } (\`${ hit.kind }\`: \`${ hit.id }\`)`;
      const lines = [heading];

      if (hit.description) {
        lines.push(hit.description);
      }
      if (hit.context) {
        lines.push('', hit.context);
      }
      if (hit.hasSkill) {
        lines.push('', `Full instructions are installed as skill \`hook-${ hit.id }\`.`);
      }

      return { code: 0, stdout: `${ lines.join('\n') }\n`, stderr: '' };
    }
    if (flags.json) {
      return { code: 0, stdout: `${ JSON.stringify(r.data, null, 2) }\n`, stderr: '' };
    }

    return {
      code:   0,
      stdout: r.data?.markdown ? `${ r.data.markdown.trimEnd() }\n` : 'No active hooks with agent context.\n',
      stderr: '',
    };
  }

  case 'guide': {
    const r = await req('GET', '/hooks/guide');

    if (!r.ok) {
      return { code: 1, stdout: '', stderr: `${ r.error }\n` };
    }

    return { code: 0, stdout: `${ r.data?.markdown || '' }`, stderr: '' };
  }

  default:
    return { code: 2, stdout: '', stderr: `Unknown command "${ cmd }".\n${ hooksCliUsage() }\n` };
  }
}

// By real path: /seed's files are a ConfigMap's symlinks, and node resolves import.meta.url but not argv[1]. Compared as
// written they never matched, and every command exited 0 having done nothing.
if (fs.existsSync(process.argv[1] || '') && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  hooksCliRun(process.argv.slice(2))
    .then((res) => {
      if (res.stdout) {
        process.stdout.write(res.stdout);
      }
      if (res.stderr) {
        process.stderr.write(res.stderr);
      }
      process.exit(res.code);
    })
    .catch((e) => {
      process.stderr.write(`${ e?.message || e }\n`);
      process.exit(1);
    });
}
