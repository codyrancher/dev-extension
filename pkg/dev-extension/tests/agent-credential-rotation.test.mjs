import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Two tabs loading together each revoked the other's token, and the pod could end up holding the
// revoked one (2026-11-26). Read off the source: credential.ts calls Rancher through devFetch.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('a page load reuses a mint from the last half hour; opening the panel mints again', () => {
  const cred = source('credential.ts');
  const ensure = cred.slice(cred.indexOf('export async function ensureAgentCredential('));

  assert.match(cred, /const REMINT_AFTER_MS = 30 \* 60 \* 1000;/);
  assert.match(ensure, /if \(!force && last && Date\.now\(\) - last\.at < REMINT_AFTER_MS\) \{\n\s+return last\.userId;/);
  assert.ok(ensure.indexOf('writeKept(MINTED_KEY') < ensure.indexOf('await mintToken()'), 'claimed before minting, so a second tab leaves it alone');
  assert.match(source('components/GlobalConversations.vue'), /await ensureAgentCredential\(\)\.catch/, 'the drawer list on every page is not forced');

  const panel = source('components/AgentPanel.vue');

  assert.match(panel, /ensureAgentCredential\(\{ force: remint \}\)/);
  assert.match(panel, /this\.setOpen\(true, \{ restored: true \}\);/, 'a panel that comes back open with the page does not force a mint');
  // Since multi-user P2.7 the panel starts its agent half once it is the person's own (startAgent), with the same rule.
  assert.match(panel, /this\.remintOnStart = !restored;/);
  assert.match(panel, /this\.refresh\(\{ remint: this\.remintOnStart \}\);/);
});

test('only older tokens are revoked, and a revoked token left in the Secret is replaced', () => {
  const cred = source('credential.ts');
  const revoke = cred.slice(cred.indexOf('async function revokeOthers('), cred.indexOf('function secretBody('));
  const ensure = cred.slice(cred.indexOf('export async function ensureAgentCredential('));

  assert.match(revoke, /\(Number\(token\?\.createdTS\) \|\| 0\) < minted\.createdTS/);
  assert.match(revoke, /return stale\.map\(\(token: any\) => String\(token\.id\)\);/);
  assert.match(ensure, /if \(heldId && heldId !== minted\.id && revoked\.includes\(heldId\)\) \{\n\s+await writeSecret\(minted\);/);
});
