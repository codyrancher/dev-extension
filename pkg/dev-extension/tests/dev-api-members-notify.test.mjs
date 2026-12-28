// POST /members/notify as the sharing sheet sends it: the member's notice, written in their own folder and nowhere else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { membersReadBell, membersRecordNotify } from '../dev-api/members.mjs';
import { personIdValid } from '../person-id.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');

/** The route's handler over a disk of its own, with what the sync said. */
function notifyOver(users, synced = { revocations: [] }) {
  const start = server.indexOf("['POST', /^\\/members\\/notify$/");
  const end = server.indexOf("}, 'p:me'],", start);
  const deps = {
    fs,
    path,
    membersRecordNotify,
    personIdValid,
    PERSON_RECORD_MOUNTS:  { users },
    personHere:            async() => ({ owner: 'local---u-alex', userId: 'u-alex' }),
    projectMembersSyncFresh: async() => synced,
    meNameOf:              async() => 'Alex Chen',
    hubPublish:            () => {},
    console:               { log: () => {} },
  };

  assert.ok(start > 0 && end > start);

  // eslint-disable-next-line no-new-func
  const route = new Function(...Object.keys(deps), `return ${ server.slice(start, end) }}];`)(...Object.values(deps));

  return (body) => route[2](null, null, body, {});
}

test('sharing with somebody leaves them a notice, in the words of what the sheet did', async(t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-'));
  const users = path.join(root, 'users');
  const bell = () => membersReadBell({ fs, path, homeDir: path.join(users, 'u-bo') }).items.map((i) => i.text);

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(users, 'u-bo'), { recursive: true });
  const notify = notifyOver(users);

  await notify({ action: 'add', userId: 'u-bo', roleTemplateName: 'workbench-viewer' });
  assert.deepEqual(bell(), ['Alex Chen shared their workspaces with you.']);
  await notify({ action: 'change', userId: 'u-bo', roleTemplateName: 'workbench-collaborator' });
  assert.equal(bell()[0], 'Alex Chen made you a collaborator on their workspaces.');
  // What the sync ended and told them of already is not said twice.
  await notifyOver(users, { revocations: [{ member: 'u-bo', owner: 'local---u-alex' }] })({ action: 'remove', userId: 'u-bo' });
  assert.equal(bell().length, 2);
});

test('an id that is a path writes nothing', async(t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-'));

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'users'));
  fs.mkdirSync(path.join(root, 'other'));
  const answer = await notifyOver(path.join(root, 'users'))({ action: 'added', memberUserId: '../other' });

  assert.equal(answer.ok, true);
  assert.equal(answer.notice, undefined);
  assert.deepEqual(fs.readdirSync(path.join(root, 'other')), []);
});
