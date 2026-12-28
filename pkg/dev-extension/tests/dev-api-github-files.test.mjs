// The one push the notes' backup and the hooks repository share, and the pull beside it: a file GitHub could not hand
// over (over 1 MB, so read as a blob, and that read refused) was taken as an empty one, and the pull then saved the hook
// with no source over the one that worked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { hooksRepoFiles, hooksRepoPull, hooksRepoPush } from '../dev-api/hooks-repo.mjs';

const hash = (bytes) => createHash('sha1').update(`blob ${ bytes.length }\0`).update(bytes).digest('hex');
const HOOK = {
  id: 'notes', kind: 'page', title: 'Notes', path: 'notes', source: '<template>hi</template>',
};

/** A private repository `fake/hooks` holding `tree` (path to blob sha), and what is asked of it. */
function repository(tree, answers = {}) {
  const asked = [];
  const base = '/repos/fake/hooks';
  const gh = async(method, path, body) => {
    asked.push({ method, path: path.replace(base, ''), body });
    const answer = answers[`${ method } ${ path.replace(base, '') }`];

    if (answer) {
      return answer;
    }
    if (method === 'GET') {
      return {
        status: 200,
        body:   {
          private: true, object: { sha: 'head' }, tree: path.includes('/git/trees/') ? Object.entries(tree).map(([p, sha]) => ({ path: p, sha, type: 'blob' })) : { sha: 'base' }, content: '',
        },
      };
    }

    return { status: 201, body: { sha: `made-${ asked.length }` } };
  };

  return { gh, asked };
}

test('a hook GitHub could not hand over ends the pull, instead of coming back empty', async() => {
  const { files } = hooksRepoFiles([HOOK]);
  const manifest = files.find((f) => f.path === 'hooks.json').bytes.toString('base64');
  const { gh } = repository({}, {
    'GET /contents/hooks.json?ref=head':      { status: 200, body: { content: manifest } },
    'GET /contents/hooks/notes.vue?ref=head': { status: 200, body: { content: '', sha: 'big' } },
    'GET /git/blobs/big':                     { status: 403, body: { message: 'rate limited' } },
  });

  await assert.rejects(hooksRepoPull({ gh, repo: 'fake/hooks' }), /reading hooks\/notes\.vue answered 403: rate limited/);
});

test('a push deletes only its own files that are gone, leaves a README somebody wrote, and commits nothing when nothing changed', async() => {
  const wanted = Object.fromEntries(hooksRepoFiles([HOOK]).files.map((f) => [f.path, hash(f.bytes)]));
  const same = repository({ ...wanted, 'README.md': 'theirs', 'docs/plan.md': 'theirs' });
  const quiet = await hooksRepoPush({ hooks: [HOOK], gh: same.gh, hash, repo: 'fake/hooks', login: 'fake' });

  assert.deepEqual([quiet.changed, quiet.commit, quiet.hookCount], [false, 'head', 1]);
  assert.ok(same.asked.every((a) => a.method === 'GET'));

  const old = repository({ ...wanted, 'README.md': 'theirs', 'docs/plan.md': 'theirs', 'hooks/gone.vue': 'old' });
  const pushed = await hooksRepoPush({ hooks: [HOOK], gh: old.gh, hash, repo: 'fake/hooks', login: 'fake' });

  assert.deepEqual([pushed.uploaded, pushed.removed], [[], ['hooks/gone.vue']]);
  assert.equal(old.asked.find((a) => a.path === '/git/commits').body.message, 'Sync 1 Workbench hook');
});

test('a public repository, and somebody else\'s that is not there, are refused before anything is written', async() => {
  const open = repository({}, { 'GET ': { status: 200, body: { private: false } } });

  await assert.rejects(hooksRepoPush({ hooks: [HOOK], gh: open.gh, hash, repo: 'fake/hooks', login: 'fake' }), (e) => e.status === 409 && /is public\. Hooks are only pushed to a private repository\./.test(e.message));
  const absent = repository({}, { 'GET ': { status: 404, body: {} } });

  await assert.rejects(hooksRepoPush({ hooks: [HOOK], gh: absent.gh, hash, repo: 'fake/hooks', login: 'other' }), (e) => e.status === 404 && /only a repository of other can be made here/.test(e.message));
  assert.ok([...open.asked, ...absent.asked].every((a) => a.method === 'GET'));
});
