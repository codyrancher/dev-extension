import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('http.ts: devApi wraps normal routes in GitHub sign-in retry, bypasses /github/signin, and devApiUrl normalizes slashes', async(t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-ext-http-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const fetched = [];
  const retried = [];

  fs.writeFileSync(path.join(dir, 'api.mjs'), `
    export const DEV_API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
    export const devFetch = async (url, init) => {
      globalThis.__httpTest.fetched.push({ url, init });
      return { ok: true, url };
    };
    export const devApiLoadUrl = (url) => 'agg:' + url;
  `);

  fs.writeFileSync(path.join(dir, 'github-signin.mjs'), `
    export const runWithGithubSigninRetry = async (fn) => {
      globalThis.__httpTest.retried.push(true);
      return fn();
    };
  `);

  const src = stripTypeScriptTypes(read('http.ts'))
    .replace("'./api'", "'./api.mjs'")
    .replace("'./github-signin'", "'./github-signin.mjs'");

  fs.writeFileSync(path.join(dir, 'http.mjs'), src);

  globalThis.__httpTest = { fetched, retried };
  t.after(() => {
    delete globalThis.__httpTest;
  });

  const { devApi, devApiUrl } = await import(pathToFileURL(path.join(dir, 'http.mjs')).href);

  const r1 = await devApi('/tools', { method: 'GET', timeoutMs: 5000 });

  assert.equal(r1.ok, true);
  assert.equal(retried.length, 1, 'normal route goes through runWithGithubSigninRetry');
  assert.equal(fetched[0].url, '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/tools');
  assert.deepEqual(fetched[0].init, { method: 'GET', timeoutMs: 5000 });

  await devApi('/github/signin/login', { method: 'POST', body: '{}' });
  assert.equal(retried.length, 1, '/github/signin/* bypasses runWithGithubSigninRetry');
  assert.equal(fetched[1].url, '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/github/signin/login');

  assert.equal(
    devApiUrl('/my-work/pr/1/artifact?path=a'),
    'agg:/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/my-work/pr/1/artifact?path=a',
  );
  assert.equal(
    devApiUrl('strata/img/1'),
    'agg:/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/strata/img/1',
    'adds leading slash when omitted',
  );
});

test('http.ts: no circular import with github-signin.ts or reviews.ts, and zero reviews.ts devApi callers', () => {
  const signin = read('github-signin.ts');
  const reviews = read('reviews.ts');

  assert.doesNotMatch(signin, /from '\.\/(?:reviews|http)'/, 'github-signin.ts calls devFetch directly');
  assert.doesNotMatch(reviews, /from '\.\/github-signin'/, 'reviews.ts no longer imports github-signin.ts');
  assert.match(reviews, /from '\.\/http'/, 'reviews.ts imports devApi/devApiUrl from http.ts');

  const walk = (dir) => {
    const out = [];

    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (!['node_modules', 'tests'].includes(entry.name)) {
          out.push(...walk(full));
        }
      } else if (/\.(ts|js|mjs|vue)$/.test(entry.name) && !entry.name.endsWith('.generated.ts')) {
        out.push(full);
      }
    }

    return out;
  };

  for (const file of walk(root)) {
    const text = fs.readFileSync(file, 'utf8');
    const rel = path.relative(root, file);

    for (const m of text.matchAll(/import\s+\{([^}]+)\}\s+from\s+['"][^'"]*reviews['"]/g)) {
      assert.doesNotMatch(m[1], /\bdevApi(?:Url)?\b/, `${ rel } still imports devApi/devApiUrl from reviews`);
    }
  }
});

test('setup-gate.ts is removed and promptAgentWith gates every agent prompt caller including WorkspaceDetail', () => {
  assert.equal(fs.existsSync(path.join(root, 'home/setup-gate.ts')), false, 'home/setup-gate.ts deleted');

  const overlay = read('overlay.ts');

  assert.match(overlay, /export async function promptAgentWith\([\s\S]*?requireSetup\(\['agent'\], why\)/);
  assert.match(overlay, /return startAgentConversationWith\(prompt, from, \{ typing \}\);/);

  for (const file of [
    'pages/MyWork.vue',
    'components/hooks/HookPromptHelp.vue',
    'components/DevSidebar.vue',
    'pages/WorkspaceDetail.vue',
  ]) {
    assert.match(read(file), /\bpromptAgentWith\(/, `${ file } uses promptAgentWith`);
  }
});
