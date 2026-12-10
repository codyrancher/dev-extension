// Multi-user phase 2, P2.12's modules (designs/multi-user/phase2-plan.md): the Releases answer is held per reader
// (releasesHeldBy) and leads with one no-token error for a reader without GitHub (releasesGithubErrors), and the lab
// page is read per viewer, answering `needs: 'confluence'` to one without Confluence (labPagesBy). server.mjs's half,
// each read made with the reader's tokens, is multiuser-p2-reader-tokens.test.mjs's.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { heldFor } from '../dev-api/hub-pace.mjs';
import { releasesHeldBy, releasesGithubErrors, RELEASES_NO_TOKEN, RELEASES_TTL_MS } from '../dev-api/releases-read.mjs';
import { labPagesBy, LAB_PAGE_TTL_MS } from '../dev-api/lab-status.mjs';
import { releasesProblems } from '../releases-view.mjs';

const A = { owner: 'local---u-early' };
const C = { owner: 'local---u-later' };
// What external-services-api answers a call with no GitHub token, and one with no Confluence token.
const NO_GITHUB = 'No GitHub token is set. Add one in Workbench\'s Settings.';
const NO_CONFLUENCE = 'No Confluence token. Connect Confluence when Workbench asks for it.';

test('the Releases answer is held per reader: C\'s is read for C, and A\'s stays A\'s for its five minutes', async() => {
  let at = 0;
  const reads = [];
  const of = releasesHeldBy((person) => heldFor(RELEASES_TTL_MS, async() => {
    reads.push(person.owner);

    return { readBy: person.owner };
  }, () => at));

  assert.deepEqual(await of(A).get(), { readBy: A.owner });
  assert.deepEqual(await of(C).get(), { readBy: C.owner }, 'not A\'s, held');
  at += RELEASES_TTL_MS - 1;
  assert.deepEqual(await of({ ...A }).get(), { readBy: A.owner });
  assert.deepEqual(reads, [A.owner, C.owner], 'A\'s was held for A');
  await of(C).get(true);
  assert.deepEqual(reads, [A.owner, C.owner, C.owner], 'C\'s refresh reads C\'s again, and only C\'s');
  await of(A).get();
  assert.equal(reads.length, 3);
});

test('a reader with no GitHub token gets "No GitHub token is set." first, once, and the page offers Connect GitHub', () => {
  const errors = releasesGithubErrors([{ message: 'Timeout', path: ['d', 'm'] }, new Error(NO_GITHUB), new Error(`external-services-api: ${ NO_GITHUB }`)]);

  assert.deepEqual(errors, [{ message: 'No GitHub token is set.', path: '' }, { message: 'Timeout', path: 'd.m' }]);
  assert.equal(RELEASES_NO_TOKEN, 'No GitHub token is set.');
  assert.deepEqual(releasesGithubErrors([new Error(NO_GITHUB)]), [{ message: RELEASES_NO_TOKEN, path: '' }], 'the whole query refused');
  // What says no token is what the page's own test says it is (releases-view.mjs, /no github token/i), in any case.
  assert.deepEqual(releasesGithubErrors([new Error('graphql: no GitHub token for this reader')]), [{ message: RELEASES_NO_TOKEN, path: '' }]);
  const banners = releasesProblems({ github: { errors: releasesGithubErrors([new Error(NO_GITHUB)]) } });

  assert.deepEqual(banners.map((b) => [b.key, !!b.connect]), [['github', true]]);
  assert.deepEqual(releasesGithubErrors([{ message: 'Timeout', path: ['r'] }]), [{ message: 'Timeout', path: 'r' }], 'a reader with a token: as before');
});

test('the lab page is read per viewer, each with their own read, and held ten minutes for that viewer', async() => {
  let at = 0;
  const reads = [];
  const page = labPagesBy({
    now:  () => at,
    read: async(person, pageId) => {
      reads.push(`${ person.owner } ${ pageId }`);

      return { text: `read by ${ person.owner }`, url: `https://wiki.invalid/${ pageId }` };
    },
  });

  assert.equal((await page(A, '42')).read.text, `read by ${ A.owner }`);
  assert.equal((await page(C, '42')).read.text, `read by ${ C.owner }`, 'not A\'s, held');
  at += LAB_PAGE_TTL_MS;
  assert.equal((await page({ ...A }, '42')).read.text, `read by ${ A.owner }`);
  assert.equal((await page(A, '43')).read.text, `read by ${ A.owner }`);
  assert.deepEqual(reads, [`${ A.owner } 42`, `${ C.owner } 42`, `${ A.owner } 43`], 'held by (person, page), for ten minutes');
  at += 1;
  await page(A, '42');
  assert.equal(reads.length, 4, 'and read again after');
});

test('a viewer with no Confluence token gets needs: confluence, not held, so the read after they connect it has the page', async() => {
  let connected = false;
  let reads = 0;
  const page = labPagesBy({
    now:  () => 0,
    read: async() => {
      reads++;
      if (!connected) {
        throw new Error(NO_CONFLUENCE);
      }

      return { text: 'Harvester | lab | v1.9.0 | https://10.0.0.6 | hp-151 |' };
    },
  });

  assert.deepEqual((await page(C, '42')).read, { error: NO_CONFLUENCE, needs: 'confluence' });
  connected = true;
  assert.match((await page(C, '42')).read.text, /Harvester/);
  assert.equal(reads, 2);
});

test('any other failure is the reason, with nothing needed, and is held as GET /lab has always held it', async() => {
  let reads = 0;
  const page = labPagesBy({
    now:  () => 0,
    read: async() => {
      reads++;
      throw new Error('Confluence answered 502');
    },
  });

  assert.deepEqual((await page(A, '42')).read, { error: 'Confluence answered 502' });
  await page(A, '42');
  assert.equal(reads, 1);
});
