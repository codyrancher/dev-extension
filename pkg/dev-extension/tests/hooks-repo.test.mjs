import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  hooksRepoNormalize,
  hooksRepoExt,
  hooksRepoFiles,
  hooksRepoPush,
  hooksRepoPull,
} from '../dev-api/hooks-repo.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';

function gitBlobSha(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);

  return crypto.createHash('sha1').update(`blob ${ buf.length }\0`).update(buf).digest('hex');
}

test('hooksRepoNormalize accepts owner/name and GitHub URLs and rejects invalid slugs', () => {
  assert.equal(hooksRepoNormalize(''), '');
  assert.equal(hooksRepoNormalize('codyrancher/dev-extension-hooks-priv'), 'codyrancher/dev-extension-hooks-priv');
  assert.equal(hooksRepoNormalize('https://github.com/codyrancher/dev-extension-hooks-priv.git'), 'codyrancher/dev-extension-hooks-priv');
  assert.throws(() => hooksRepoNormalize('not-a-slug'), { status: 400 });
});

test('hooksRepoFiles emits deterministic extensions, manifest, and optional context/skill files', () => {
  const { files, hookCount } = hooksRepoFiles([
    {
      id: 'b-page', kind: 'page', title: 'B', path: 'b', source: '<template>b</template>', context: 'ctx', skill: 'sk',
    },
    {
      id: 'a-nav', kind: 'nav', title: 'Nav', source: 'export function bar(x){return x;}',
    },
    {
      id: 'c-tool', kind: 'tool', title: 'Tool', source: 'kind: tool\napiVersion: 1\nname: c\n',
    },
  ], { rancher: 'uid-1' });

  assert.equal(hookCount, 3);
  assert.equal(hooksRepoExt({ kind: 'nav', source: 'kind: nav\nbar: []' }), 'yaml');
  assert.equal(hooksRepoExt({ kind: 'nav', source: 'export function bar(){}' }), 'js');
  const paths = files.map((f) => f.path);

  assert.ok(paths.includes('README.md'));
  assert.ok(paths.includes('hooks.json'));
  assert.ok(paths.includes('hooks/a-nav.js'));
  assert.ok(paths.includes('hooks/b-page.vue'));
  assert.ok(paths.includes('hooks/b-page.context.md'));
  assert.ok(paths.includes('hooks/b-page.skill.md'));
  assert.ok(paths.includes('hooks/c-tool.yaml'));
});

test('hooksRepoPush refuses public repositories and creates private ones on 404', async() => {
  const publicGh = async(method, p) => {
    if (method === 'GET' && p === '/repos/alice/pub') {
      return { status: 200, body: { private: false, default_branch: 'main' } };
    }

    return { status: 404, body: {} };
  };

  await assert.rejects(
    hooksRepoPush({
      hooks: [], gh: publicGh, hash: gitBlobSha, repo: 'alice/pub', login: 'alice',
    }),
    { status: 409 },
  );

  let createdBody = null;
  const blobs = new Map();
  let seq = 1;
  const fakeGh = async(method, p, body) => {
    if (method === 'GET' && p === '/repos/alice/hooks-priv') {
      return { status: 404, body: {} };
    }
    if (method === 'POST' && p === '/user/repos') {
      createdBody = body;

      return { status: 201, body: { private: true, default_branch: 'main' } };
    }
    if (method === 'GET' && p === '/repos/alice/hooks-priv/git/ref/heads/main') {
      return { status: 200, body: { object: { sha: 'head-1' } } };
    }
    if (method === 'GET' && p === '/repos/alice/hooks-priv/git/commits/head-1') {
      return { status: 200, body: { tree: { sha: 'tree-1' } } };
    }
    if (method === 'GET' && p === '/repos/alice/hooks-priv/git/trees/tree-1?recursive=1') {
      return { status: 200, body: { tree: [] } };
    }
    if (method === 'POST' && p === '/repos/alice/hooks-priv/git/blobs') {
      const sha = `blob-${ seq++ }`;

      blobs.set(sha, body.content);

      return { status: 201, body: { sha } };
    }
    if (method === 'POST' && p === '/repos/alice/hooks-priv/git/trees') {
      return { status: 201, body: { sha: 'tree-2' } };
    }
    if (method === 'POST' && p === '/repos/alice/hooks-priv/git/commits') {
      return { status: 201, body: { sha: 'commit-2' } };
    }
    if (method === 'PATCH' && p === '/repos/alice/hooks-priv/git/refs/heads/main') {
      return { status: 200, body: { object: { sha: body.sha } } };
    }

    return { status: 404, body: {} };
  };

  const pushed = await hooksRepoPush({
    hooks: [{ id: 'otp', kind: 'page', title: 'OTP', path: 'otp', source: '<template>otp</template>' }],
    gh:    fakeGh,
    hash:  gitBlobSha,
    repo:  'alice/hooks-priv',
    login: 'alice',
    wait:  async() => {},
  });

  assert.equal(createdBody?.private, true);
  assert.equal(pushed.created, true);
  assert.equal(pushed.changed, true);
  assert.equal(pushed.commit, 'commit-2');
  assert.ok(pushed.uploaded.includes('hooks/otp.vue'));
  assert.ok(pushed.uploaded.includes('hooks.json'));
});

test('hooksRepoPull reads hooks.json and companion source files', async() => {
  const { files } = hooksRepoFiles([
    {
      id: 'otp', kind: 'page', title: 'OTP', path: 'otp', source: '<template>hi</template>', context: 'use otp',
    },
  ]);
  const byPath = new Map(files.map((f) => [f.path, f.bytes.toString('base64')]));
  const fakeGh = async(method, p) => {
    if (method === 'GET' && p === '/repos/alice/hooks-priv') {
      return { status: 200, body: { private: true, default_branch: 'main' } };
    }
    if (method === 'GET' && p === '/repos/alice/hooks-priv/git/ref/heads/main') {
      return { status: 200, body: { object: { sha: 'commit-9' } } };
    }
    const m = /^\/repos\/alice\/hooks-priv\/contents\/(.+)\?ref=commit-9$/.exec(p);

    if (m) {
      const fp = decodeURIComponent(m[1]);

      if (byPath.has(fp)) {
        return { status: 200, body: { content: byPath.get(fp) } };
      }
    }

    return { status: 404, body: {} };
  };

  const pulled = await hooksRepoPull({ gh: fakeGh, repo: 'alice/hooks-priv' });

  assert.equal(pulled.commit, 'commit-9');
  assert.equal(pulled.hooks.length, 1);
  assert.equal(pulled.hooks[0].id, 'otp');
  assert.equal(pulled.hooks[0].source, '<template>hi</template>');
  assert.equal(pulled.hooks[0].context, 'use otp');
});

test('ui-aggregator-api allowlist permits /me/hooks/repo mutations', () => {
  assert.equal(uiAggDevApiAllowed('PUT', '/me/hooks/repo'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/me/hooks/repo/push'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/me/hooks/repo/pull'), true);
});
