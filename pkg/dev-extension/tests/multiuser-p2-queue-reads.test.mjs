// Multi-user phase 2, P2.9's queue module (designs/multi-user/phase2-plan.md): the side reads and the pickers are each
// person's own (myWorkReadsBy), and a person with no GitHub token gets the queue's usual answer with one reason
// (myWorkQueueTokenless). server.mjs's half, the queue per caller and the poll per person, is
// multiuser-p2-queue.test.mjs's.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  myWorkReads, myWorkReadsBy, myWorkQueueTokenless, MY_WORK_NO_TOKEN, MY_WORK_QUEUE_SHAPE, MY_WORK_POOL_QUERY, MY_WORK_PICKER_MS,
} from '../dev-api/my-work-queue.mjs';
import { queueStanding, workOfQueue } from '../my-work-standing.mjs';

const A = { owner: 'u-early', userId: 'u-early' };
const C = { owner: 'u-later', userId: 'u-later' };
const NOW = Date.parse('2026-12-10T12:00:00Z');

const issueNode = (number, repo, title = `issue ${ number }`) => ({
  id: `I_${ number }`, number, title, url: `https://github.com/${ repo }/issues/${ number }`, state: 'OPEN', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z', repository: { nameWithOwner: repo }, labels: { nodes: [] }, assignees: { nodes: [] },
});
const conn = (nodes) => ({ nodes, pageInfo: { hasNextPage: false } });

/**
 * GitHub as two people see it: each call is told whose it is by the `make` closure, as server.mjs's reads act as the
 * person they are made for. A sees a private repository's collaborators and its issue; C sees neither.
 */
function github(clock) {
  const asked = [];
  const changed = [];
  const make = (person) => myWorkReads({
    now:     () => clock.at,
    changed: (what) => changed.push(`${ person.owner } ${ what }`),
    graphql: async(query, variables) => {
      asked.push(`${ person.owner } ${ query === MY_WORK_POOL_QUERY ? 'pool' : variables?.owner ? `tracked ${ variables.owner }/${ variables.name }` : 'boards' }`);
      if (variables?.owner) {
        return { data: { repository: person === A ? { i7: issueNode(7, 'o/private') } : { i7: null } } };
      }

      return query === MY_WORK_POOL_QUERY ? { data: { unassigned: conn([issueNode(person === A ? 1 : 2, 'rancher/dashboard')]) } } : { data: { issues: conn([]) } };
    },
    rest: async(apiPath) => {
      asked.push(`${ person.owner } ${ apiPath }`);
      if (person !== A) {
        throw Object.assign(new Error('GitHub GET -> 403'), { status: 403 });
      }

      return [{ login: 'alice', avatar_url: 'https://a' }];
    },
  });

  return { asked, changed, of: myWorkReadsBy(make) };
}

test('each person has their own reads: the same person twice is one, two people are two', () => {
  const { of } = github({ at: NOW });

  assert.equal(of(A), of({ ...A }), 'keyed by the owner, not by the object handed in');
  assert.notEqual(of(A), of(C));
});

test('A\'s collaborators, held ten minutes, are never C\'s answer: C\'s own read is refused', async() => {
  const clock = { at: NOW };
  const { asked, of } = github(clock);

  assert.deepEqual(await of(A).collaborators('o/private'), [{ login: 'alice', avatar: 'https://a', from: 'collaborator' }]);
  clock.at += MY_WORK_PICKER_MS - 1;
  await assert.rejects(of(C).collaborators('o/private'), /403/, 'C asks GitHub as C, inside A\'s ten minutes');
  assert.deepEqual(asked, ['u-early /repos/o/private/collaborators?permission=push&per_page=100', 'u-later /repos/o/private/collaborators?permission=push&per_page=100']);
  assert.deepEqual(await of(A).collaborators('o/private'), [{ login: 'alice', avatar: 'https://a', from: 'collaborator' }]);
  assert.equal(asked.length, 2, 'A\'s is still held for A');
});

test('a private issue A\'s token read is not in C\'s tracked issues: it is one C cannot read', async() => {
  const { asked, of } = github({ at: NOW });
  const mine = await of(A).tracked('o/private', [7]);
  const theirs = await of(C).tracked('o/private', [7]);

  assert.deepEqual(mine.map((i) => i.key), ['o/private#7']);
  assert.deepEqual(theirs, [], 'what server.mjs counts as `unreadable: 1`');
  assert.deepEqual(asked, ['u-early tracked o/private', 'u-later tracked o/private']);
});

test('the side caches do not cross, and C\'s Refresh reads C\'s again and leaves A\'s alone', async() => {
  const clock = { at: NOW };
  const { asked, changed, of } = github(clock);
  const a = await of(A).sides();
  const c = await of(C).sides();

  assert.deepEqual(a.pool.list.map((i) => i.number), [1]);
  assert.deepEqual(c.pool.list.map((i) => i.number), [2], 'C\'s pool is C\'s read, not A\'s held one');
  assert.deepEqual(asked.sort(), ['u-early boards', 'u-early pool', 'u-later boards', 'u-later pool']);
  asked.length = 0;
  await of(C).sides({ force: true });
  assert.deepEqual(asked.sort(), ['u-later boards', 'u-later pool'], 'only C\'s were read again');
  await of(A).sides();
  assert.equal(asked.length, 2, 'A\'s are still held');
  assert.deepEqual(changed.sort(), ['u-early boards', 'u-early pool', 'u-later boards', 'u-later pool'], 'each change is said for its person');
});

test('no GitHub token: the usual answer, every list empty, one reason, and the page offers Connect GitHub (pm B6)', () => {
  const answer = myWorkQueueTokenless(NOW);
  const work = workOfQueue(answer);

  assert.equal(answer.shape, MY_WORK_QUEUE_SHAPE);
  assert.equal(answer.poll.reason, 'No GitHub token is set for you.');
  assert.equal(MY_WORK_NO_TOKEN, answer.poll.reason);
  assert.equal(answer.login, '', 'nobody\'s login, least of all the person who has one');
  for (const list of ['reviewing', 'mine', 'issues', 'assignedPrs', 'unassigned']) {
    assert.deepEqual(work[list], [], list);
  }
  assert.deepEqual(queueStanding(answer), { state: 'setup', note: 'Connect GitHub to see the pull requests and issues waiting on you.' });
  // An answer of a shape of its own would not be: the page calls it unavailable, with no way out.
  assert.equal(queueStanding({ items: [], why: MY_WORK_NO_TOKEN }).state, 'unavailable');
});
