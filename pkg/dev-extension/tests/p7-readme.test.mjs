// Programmatic verification of all P7 README acceptance criteria (C1-C15) on /README.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { releaseNotesForbiddenIn } from '../release-notes.mjs';
import { check, REPO_ROOT } from './personal-data-guard.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const README_PATH = path.join(REPO_ROOT, 'README.md');
const GUARD_PATH = path.join(HERE, 'personal-data-guard.mjs');

const readReadme = () => fs.readFileSync(README_PATH, 'utf8');

function sectionOf(text, heading) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim() === heading);

  assert.ok(start !== -1, `Missing section heading: ${ heading }`);
  let end = lines.length;

  for (let i = start + 1; i < lines.length; i++) {
    if (/^##?\s+/.test(lines[i])) {
      end = i;
      break;
    }
  }

  return lines.slice(start, end).join('\n');
}

test('C1: README.md exists, fits the 70-150 line budget, and has the 5 required top-level sections in order', () => {
  assert.ok(fs.existsSync(README_PATH), 'README.md must exist');
  const text = readReadme();
  const lines = text.split('\n');
  // wc -l counts newline characters
  const wcLines = text.endsWith('\n') ? lines.length - 1 : lines.length;

  assert.ok(wcLines >= 70 && wcLines <= 150, `Expected 70-150 lines, got ${ wcLines }`);

  const topHeadings = lines.filter((l) => /^#{1,2}\s+/.test(l));

  assert.deepEqual(topHeadings, [
    '# Dev',
    '## See it in action',
    '## Install',
    '## First run and credentials',
    '## Updates, rollback, and removal',
  ]);
});

test('C2: Personal-data guard passes on the repository and on README.md via --stdin', () => {
  const { remaining, problems } = check();

  assert.deepEqual(remaining, []);
  assert.deepEqual(problems, []);

  const out = execFileSync(process.execPath, [GUARD_PATH, '--stdin'], {
    input:    readReadme(),
    encoding: 'utf8',
    cwd:      REPO_ROOT,
  });

  assert.equal(out.trim(), '');
});

test('C3: Three video slots are present in order under ## See it in action and formatted on standalone lines with blank lines above and below', () => {
  const text = readReadme();
  const section = sectionOf(text, '## See it in action');
  const lines = section.split('\n');

  const slots = [
    { marker: '<!-- VIDEO: install -->', label: /install/i },
    { marker: '<!-- VIDEO: first-issue -->', label: /first issue/i },
    { marker: '<!-- VIDEO: first-review -->', label: /first pull request/i },
  ];

  let lastIndex = -1;

  for (const slot of slots) {
    const idx = lines.findIndex((l, i) => i > lastIndex && (l === slot.marker || /^https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]+$/.test(l) || /^https?:\/\/\S+\.(?:mp4|webm|mov)$/.test(l)));

    assert.ok(idx > lastIndex, `Video slot for ${ slot.marker } not found in order`);
    assert.equal(lines[idx - 1], '', `Expected blank line immediately above ${ lines[idx] }`);
    assert.equal(lines[idx + 1], '', `Expected blank line immediately below ${ lines[idx] }`);

    // Must have a caption paragraph above the blank line
    const caption = lines[idx - 2] || '';

    assert.ok(caption.length > 20 && !caption.startsWith('#'), `Expected a one-sentence description above ${ lines[idx] }, got "${ caption }"`);
    lastIndex = idx;
  }

  const markerIndices = [
    lines.indexOf('<!-- VIDEO: install -->'),
    lines.indexOf('<!-- VIDEO: first-issue -->'),
    lines.indexOf('<!-- VIDEO: first-review -->'),
  ];

  if (markerIndices.every((i) => i !== -1)) {
    assert.ok(markerIndices[0] < markerIndices[1] && markerIndices[1] < markerIndices[2], 'Video markers must be in order: install, first-issue, first-review');
  }
});

test('C4: ## Install states all four prerequisites (single-node Rancher v2.10+ & multi-node refused, admin account, CPU/RAM/disk floor & recommended, outbound HTTPS)', () => {
  const install = sectionOf(readReadme(), '## Install');

  assert.match(install, /single-node Rancher v2\.10 or newer/i);
  assert.match(install, /multi-node Rancher[\s\S]*refuse/i);
  assert.match(install, /Rancher administrator/i);
  assert.match(install, /2 CPUs,\s*8 GiB of memory,\s*and 30 GiB of free disk/);
  assert.match(install, /4 CPUs,\s*16 GiB of memory,\s*and 60 GiB of free disk/);
  assert.match(install, /HTTPS/);
  assert.match(install, /chart site/i);
  assert.match(install, /Docker Hub/);
  assert.match(install, /lscr\.io/);
});

test('C5: ## Install instructs completing Rancher first-login password, Server URL, and EULA before opening Extensions', () => {
  const install = sectionOf(readReadme(), '## Install');

  assert.match(install, /password/i);
  assert.match(install, /Server URL/);
  assert.match(install, /EULA/);
  assert.match(install, /before opening \*\*Extensions\*\*/);
});

test('C6: ## Install gives the repository addition path and names both Add Repository (v2.15+) and Create (v2.10-v2.14) with Authentication None', () => {
  const install = sectionOf(readReadme(), '## Install');

  assert.match(install, /Extensions/);
  assert.match(install, /three-dots menu/);
  assert.match(install, /Manage Repositories/);
  assert.match(install, /Add Repository/);
  assert.match(install, /v2\.15\+/);
  assert.match(install, /Create/);
  assert.match(install, /v2\.10-v2\.14/);
  assert.match(install, /Index URL/);
  assert.match(install, /Authentication[\s\S]*\*\*None\*\*/);
});

test('C7: ## Install explains why Rancher warns about pre-authentication loading (noAuth fits login screen to a phone)', () => {
  const install = sectionOf(readReadme(), '## Install');

  assert.match(install, /before authentication/);
  assert.match(install, /noAuth/);
  assert.match(install, /login[\s\S]*phone/i);
  assert.match(install, /creates nothing before an administrator/i);
});

test('C8: ## Install covers the yellow "Extensions changed - reload required" banner -> Reload -> Open Dev -> Set up Dev', () => {
  const install = sectionOf(readReadme(), '## Install');

  assert.match(install, /yellow/i);
  assert.match(install, /Extensions changed - reload required/);
  assert.match(install, /\*\*Reload\*\*/);
  assert.match(install, /\*\*Open Dev\*\*/);
  assert.match(install, /\*\*Set up Dev\*\*/);
});

test('C9: ## First run and credentials covers progressive token intake (Tools & Notes before token, Connect GitHub first, on-demand prompts, Settings -> Connections)', () => {
  const firstRun = sectionOf(readReadme(), '## First run and credentials');

  assert.match(firstRun, /\*\*Tools\*\* and \*\*Notes\*\* work right away before any token/i);
  assert.match(firstRun, /\*\*Connect GitHub\*\* on \*\*My Work\*\*/);
  assert.match(firstRun, /Claude Code/);
  assert.match(firstRun, /Commit author,\s*fork,\s*and agent attribution/i);
  for (const integration of ['Jira', 'Confluence', 'Figma', 'AWS', 'VPN', 'SUSE registry', 'Notes']) {
    assert.ok(firstRun.includes(integration), `Expected ${ integration } in ## First run and credentials`);
  }
  assert.match(firstRun, /\*\*Settings -> Connections\*\*/);
});

test('C10: ## First run and credentials covers guided first issue fix and first code review via First steps on My Work and Ask Dev, stopping for human inspection', () => {
  const firstRun = sectionOf(readReadme(), '## First run and credentials');

  assert.match(firstRun, /\*\*First steps\*\*/);
  assert.match(firstRun, /\*\*My Work\*\*/);
  assert.match(firstRun, /\*\*Ask Dev\*\*/);
  assert.match(firstRun, /\*\*Open draft pull request\*\*/);
  assert.match(firstRun, /keep,\s*edit,\s*or delete[\s\S]*before you[\s\S]*post/i);
});

test('C11: ## Updates, rollback, and removal covers Settings -> Dev version, 10-minute verification and automatic rollback, manual Go back, and P5 D5 broken-bundle recovery', () => {
  const updates = sectionOf(readReadme(), '## Updates, rollback, and removal');

  assert.match(updates, /\*\*Settings -> Dev version\*\*/);
  assert.match(updates, /10 minutes/);
  assert.match(updates, /automatically rolls back/i);
  assert.match(updates, /\*\*Go back\*\*/);
  assert.match(updates, /fails to load in the browser[\s\S]*Rancher's \*\*Extensions\*\* page[\s\S]*previous version/i);
});

test('C12: ## Updates, rollback, and removal covers full removal via Settings -> Remove Dev vs Rancher Uninstall', () => {
  const updates = sectionOf(readReadme(), '## Updates, rollback, and removal');

  assert.match(updates, /\*\*Settings -> Remove Dev\*\*/);
  assert.match(updates, /\*\*Uninstall\*\*[\s\S]*\*\*Extensions\*\* page[\s\S]*removes only the UI plugin/i);
});

test('C13: Zero references to Focus anywhere in README.md', () => {
  const text = readReadme();

  assert.equal(/focus/i.test(text), false, 'README.md must not contain the word "focus"');
});

test('C14: Zero internal jargon from releaseNotesForbiddenIn or legacy README terms', () => {
  const text = readReadme();

  assert.deepEqual(releaseNotesForbiddenIn(text), []);
  const legacyPattern = /StudioTerminal|__agents|rancher-dev|dashboard-preview|dev-browser|Apps Plus app|Leased|Dev Live|10\.43\.200\.80|172-17-0-2/i;

  assert.equal(legacyPattern.test(text), false, `README.md matched forbidden legacy term: ${ text.match(legacyPattern)?.[0] }`);
});

test('C15: Zero em/en dashes, pure ASCII, and clean American English', () => {
  const text = readReadme();

  assert.equal(/[—–]/.test(text), false, 'README.md must not contain em dashes (—) or en dashes (–)');
  assert.equal(/[^\x09\x0a\x20-\x7e]/.test(text), false, 'README.md must be pure ASCII so locale grep ranges on [—–] never false-match');
  const britishPattern = /\b(cancelled|colour|organisation|authorise|authorised|behaviour|labelled)\b/i;

  assert.equal(britishPattern.test(text), false, `README.md matched British spelling: ${ text.match(britishPattern)?.[0] }`);
});
