// Multi-user phase 3 (phase3-plan-design.md §11): once Workbench's user role exists, the no-access state asks for access
// rather than saying Workbench is for administrators, the page reads the panel's words rather than repeating them, and
// the administrator's setup step says who can use it. Neither sentence from before the role is left anywhere in pkg.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ME_RECORD_NO_ACCESS, meRecordPanelCopy } from '../me-record.mjs';
import { setupStatusOf } from '../setup-status.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = path.join(here, '..');
const pkg = path.join(ext, '..');
const read = (file) => fs.readFileSync(path.join(ext, file), 'utf8');

const ASK = 'Ask one of this Rancher\'s administrators to give you access.';
// The sentences from before the role, put together here so this file does not hold them itself.
const OLD = [
  ['Only this Rancher\'s administrators', 'can use it for now.'],
  ['Only administrators', 'can use Workbench'],
  ['For now Workbench is for Rancher administrators only;', 'per-person access is coming.'],
].map((parts) => parts.join(' '));

test('the no-access state asks for access, and the page reads the panel\'s words rather than repeating them', () => {
  assert.deepEqual(ME_RECORD_NO_ACCESS, { title: 'You can\'t open Workbench', description: ASK });
  assert.deepEqual(meRecordPanelCopy({ state: 'no-access' }), { tone: 'info', line: 'You can\'t open Workbench', fix: ASK });

  const shell = read('pages/DevShell.vue');
  const state = shell.slice(shell.indexOf('v-if="gate === \'no-access\'"'), shell.indexOf('</Box>', shell.indexOf('v-if="gate === \'no-access\'"')));

  assert.match(shell, /^import \{ ME_RECORD_NO_ACCESS(, ME_RECORD_DRAWER_ONLY)? \} from '\.\.\/me-record\.mjs';$/m);
  assert.match(shell, /^\s+noAccessWords:\s+ME_RECORD_NO_ACCESS,$/m);
  assert.match(state, /\n\s+:description="noAccessWords\.description"\n/);
  assert.doesNotMatch(state, /\sdescription="/, 'no words of its own');
  assert.match(state, /title="You can't open Workbench"/);
  assert.match(state, /label="Back to Rancher"/);
});

test('the administrator\'s setup step says who can use Workbench', () => {
  const install = (admin) => ({
    checked: true, admin, phase: 'ready', devApiReachable: true,
  });
  const status = (admin) => setupStatusOf({
    install: install(admin), keys: ['GH_TOKEN'], prefs: { cli: 'claude' }, read: true,
  });
  const step = status(true).steps.find((s) => s.id === 'access');

  assert.deepEqual({ label: step.label, why: step.why, state: step.state, required: step.required }, {
    label: 'Who can use Workbench', why: 'Administrators, and anyone given access to Workbench.', state: 'done', required: false,
  });
  assert.equal(status(false).steps.find((s) => s.id === 'access'), undefined, 'said to administrators only');
});

test('neither sentence from before the role is left anywhere in pkg', () => {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') {
        continue;
      }
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const text = fs.readFileSync(full, 'utf8');

        for (const old of OLD) {
          if (text.includes(old) || text.includes(old.replace(/'/g, '\\\''))) {
            found.push(`${ path.relative(pkg, full) }: ${ old }`);
          }
        }
      }
    }
  };

  walk(pkg);
  assert.deepEqual(found, []);
});
