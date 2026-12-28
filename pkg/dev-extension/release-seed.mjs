// Whether the skills repository a release names lays out a shell this release's services accept. The commands of a
// workspace run through the `bin/dev-shell` and `bin/e2e-shell` that repository's layout step writes, and each has to
// ask dev-api for a ticket and hand it to the broker in the pod: without one, git, gh and kubectl in the workspace are
// refused ("This command carries no proof"). The repository is not this one, so it can fall behind this one, and the
// public one did: every new installation's workspaces had no access to GitHub or Rancher (2026-12-28).
//
// scripts/promote-release.mjs asks before a release goes to the public site. By hand, for a repository or a checkout:
//
//   node pkg/dev-extension/release-seed.mjs <owner/name | directory>
//
// It lays the seed out in a temporary directory and runs both shells there, with stand-ins for curl and kubectl.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { AI_SKILLS_ROOT, seedKeyFor } from './dev-api/ai-skills-store.mjs';
import { PROOF_BROKER, PROOF_TICKET_ENV } from './workspace-proof.mjs';

const WORKSPACE = 'seed-check';
const TICKET = 't1.c2VlZC1jaGVjaw.c2VlZC1jaGVjaw';

/** The seed a checkout of a skills repository gives a workspace, `{ <seed key>: text }`, as dev-api reads it. */
export function releaseSeedFiles(dir) {
  const root = path.join(dir, AI_SKILLS_ROOT);
  const seed = {};

  for (const entry of fs.existsSync(root) ? fs.readdirSync(root, { recursive: true, withFileTypes: true }) : []) {
    const file = path.join(entry.parentPath ?? entry.path, entry.name);
    const key = entry.isFile() && seedKeyFor(path.relative(dir, file));

    if (key) {
      seed[key] = fs.readFileSync(file, 'utf8');
    }
  }

  return seed;
}

/** Why workspaces laid out from `seed` would be refused by this release's services, or '' when they would not. */
export function releaseSeedProblem(seed) {
  if (!seed['layout.mjs']) {
    return `it has no ${ AI_SKILLS_ROOT }/seed/layout.mjs`;
  }
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'release-seed-'));
  const tree = path.join(top, WORKSPACE);
  const stubs = path.join(top, 'stubs');
  // Nothing of this process's environment reaches the repository's code: no token, no session, no kubeconfig.
  const env = { PATH: `${ stubs }:${ path.dirname(process.execPath) }:/usr/local/bin:/usr/bin:/bin`, HOME: top };
  const run = (command, args, more = {}) => spawnSync(command, args, {
    cwd: top, encoding: 'utf8', timeout: 60_000, env: { ...env, ...more },
  });
  const stub = (name, body) => fs.writeFileSync(path.join(stubs, name), `#!/bin/sh\n${ body }\n`, { mode: 0o755 });

  try {
    fs.mkdirSync(stubs);
    fs.mkdirSync(path.join(tree, 'dashboard'), { recursive: true });
    fs.writeFileSync(path.join(top, 'seed.json'), JSON.stringify(seed));
    fs.writeFileSync(path.join(top, 'layout.mjs'), seed['layout.mjs']);
    const laid = run(process.execPath, [path.join(top, 'layout.mjs')], {
      DEV_SEED_FILE: path.join(top, 'seed.json'), DEV_PROJECT: WORKSPACE, DEV_ROOT: tree, DEV_WORKDIR: path.join(tree, 'dashboard'), DEV_HOME: path.join(tree, '.home'),
    });

    if (laid.status !== 0) {
      const said = laid.stderr || laid.error?.message || '';

      return `its layout step failed: ${ /^\w*Error\b.*/m.exec(said)?.[0] || said.trim().slice(-200) }`;
    }
    // A ticket only for the request dev-api serves: POST /workspaces/<name>/proofs.
    stub('curl', `case " $* " in *" POST "*"/workspaces/${ WORKSPACE }/proofs "*) printf '{"ticket":"${ TICKET }"}' ;; *) exit 22 ;; esac`);
    stub('kubectl', `case " $* " in *" exec "*) printf '%s\\n' "$@" > ${ path.join(top, 'exec') } ;; esac`);
    for (const shell of ['dev-shell', 'e2e-shell']) {
      const file = path.join(tree, 'bin', shell);

      if (!fs.existsSync(file)) {
        return `its layout step writes no bin/${ shell }`;
      }
      // The shell puts the agent pod's own directories first on its PATH, where the real kubectl is.
      fs.writeFileSync(path.join(top, shell), fs.readFileSync(file, 'utf8').replace(/^PATH=.*$/gm, `PATH=${ env.PATH }`), { mode: 0o755 });
      fs.rmSync(path.join(top, 'exec'), { force: true });
      const ran = run(path.join(top, shell), ['true']);
      const exec = fs.existsSync(path.join(top, 'exec')) ? fs.readFileSync(path.join(top, 'exec'), 'utf8') : '';

      if (!exec) {
        return `its bin/${ shell } ran nothing in the workspace: ${ (ran.stderr || '').trim().slice(-200) }`;
      }
      if (!exec.split('\n').includes(`${ PROOF_TICKET_ENV }=${ TICKET }`) || !exec.includes(`${ PROOF_BROKER } run`)) {
        return `its bin/${ shell } asks dev-api for no ticket, so git, gh and kubectl in a workspace are refused ("This command carries no proof")`;
      }
    }

    return '';
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
}

/** The same for a GitHub repository's default branch, read as a new installation reads it: with no credential. */
export function releaseSeedRepoProblem(repo) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-seed-repo-'));

  try {
    const cloned = spawnSync('git', ['-c', 'credential.helper=', 'clone', '-q', '--depth', '1', `https://github.com/${ repo }.git`, dir], {
      encoding: 'utf8', timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });

    return cloned.status === 0 ? releaseSeedProblem(releaseSeedFiles(dir)) : 'it could not be read without signing in';
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const from = process.argv[2] || '';
  const problem = fs.existsSync(from) ? releaseSeedProblem(releaseSeedFiles(from)) : releaseSeedRepoProblem(from);

  console.log(`${ from }: ${ problem || 'its workspaces\' commands carry a ticket' }`);
  process.exitCode = problem ? 1 : 0;
}
