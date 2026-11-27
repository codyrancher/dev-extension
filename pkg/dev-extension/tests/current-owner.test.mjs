// Who is asking (api.ts currentOwner): one read of /v3/users?me=true however many ask at once, the answer
// kept for the page's life, and an empty answer read again next time. A page load asked fourteen times at
// once (2026-11-27) because only the answer was cached, not the read in flight.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const api = fs.readFileSync(new URL('../api.ts', import.meta.url), 'utf8');

/** currentOwner and the state it keeps, out of api.ts, run with a fake read. */
function ownerWith(devFetch) {
  const from = api.indexOf("let secretOwner = '';");
  const to = api.indexOf('async function secretStoreName(');
  const source = api.slice(from, to)
    .replace(/^const sanitiseOwner = .*$/m, '')
    .replace(/: Promise<string> \| null/g, '')
    .replace(/\): Promise<string> \{/g, ') {')
    .replace(/export async function/g, 'async function');

  assert.ok(from > 0 && to > from, 'currentOwner is where it was');

  // eslint-disable-next-line no-new-func
  return new Function('devFetch', 'sanitiseOwner', `${ source }; return currentOwner;`)(devFetch, (id) => String(id).replace(/[^a-z0-9-]/gi, '-').toLowerCase());
}

// A timeout, not a hang: without the shared read, thirteen of the fourteen asks never settle.
test('fourteen callers at once make one read, and all hear the same owner', { timeout: 3000 }, async() => {
  let reads = 0;
  let answer;
  const currentOwner = ownerWith(() => {
    reads++;

    return new Promise((resolve) => {
      answer = () => resolve({ data: [{ principalIds: ['local://u-abc12'] }] });
    });
  });
  const asked = Array.from({ length: 14 }, () => currentOwner());

  answer();
  const owners = await Promise.all(asked);

  assert.equal(reads, 1);
  assert.deepEqual([...new Set(owners)], ['local---u-abc12']);
  // Kept: a later ask reads nothing.
  assert.equal(await currentOwner(), 'local---u-abc12');
  assert.equal(reads, 1);
});

test('a failed or empty read is not kept: the next ask reads again', async() => {
  let reads = 0;
  const currentOwner = ownerWith(() => {
    reads++;

    return reads === 1 ? Promise.reject(new Error('401')) : Promise.resolve({ data: [{ id: 'u-x' }] });
  });

  assert.equal(await currentOwner(), '');
  assert.equal(await currentOwner(), 'u-x');
  assert.equal(reads, 2);
});
