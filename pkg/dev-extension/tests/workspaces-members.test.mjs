// The Members sheet said things nobody had answered: "No Rancher user matches" of a search that failed, and "Nobody else
// can see your workspaces yet." over ten members and a filter none of them matches.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compile, flush, mount, read, stub, Vue } from './sfc-mount-rig.mjs';

const names = [...new Set([...read('components/MembersSheet.vue').matchAll(/<((?:Ui)?[A-Z]\w+)/g)].map((m) => m[1]))];
const people = Array.from({ length: 11 }, (_, i) => ({ userId: `u-${ i }`, displayName: `Person ${ i }`, role: 'viewer' }));

async function sheet({ members = people, search = async() => [] } = {}) {
  const Sheet = compile('components/MembersSheet.vue', {
    ...Object.fromEntries(names.map((n) => [n, stub(n, { slots: ['footer', 'title', 'meta', 'actions'] })])),
    NarrowMixin: {}, currentUserId: async() => 'u-me', formatRancherError: String, firstName: String,
    listMembers: async() => ({ members }), searchMembers: search, notifyMembers: async() => {},
    createMemberBinding: async() => {}, patchMemberBinding: async() => {}, deleteMemberBinding: async() => {},
  });
  const ref = Vue.ref(null);
  const at = mount(() => Vue.h(Sheet, { ref }));

  await flush();

  return { ...at, sheet: ref.value, q: (id) => at.host.querySelector(`[data-testid="${ id }"]`) };
}

test('a filter that matches nobody says so; only an empty list says nobody else can see them', async(t) => {
  const some = await sheet();
  const none = await sheet({ members: [] });

  t.after(() => { some.unmount(); none.unmount(); });
  some.sheet.filter = 'zz';
  await flush();
  assert.equal(some.q('members-empty').getAttribute('message'), 'No member matches “zz”.');
  assert.equal(none.q('members-empty').getAttribute('message'), 'Nobody else can see your workspaces yet.');
});

test('a search that failed is not a search that found nobody', async(t) => {
  let fails = true;
  const at = await sheet({
    search: async() => {
      if (fails) {
        throw new Error('503');
      }

      return [];
    },
  });

  t.after(() => at.unmount());
  at.sheet.query = 'sam';
  await at.sheet.runSearch('sam');
  assert.match(at.sheet.emptySearchText, /could not be searched/);
  fails = false;
  await at.sheet.runSearch('sam');
  assert.equal(at.sheet.emptySearchText, 'No Rancher user matches “sam”.');
});

test('what each role gives is what they get: nobody is promised the owner\'s conversations (V86)', async(t) => {
  const at = await sheet();

  t.after(() => at.unmount());
  assert.equal(at.sheet.introLineTwo, 'Members see every workspace you have, now and later. Viewers follow each one: its stage, issue and pull request. Collaborators also work in it, with their own agent, and push as themselves.');
  assert.equal(at.sheet.addMenu[0].description, 'Follows each workspace: its stage, issue and pull request');
  at.sheet.hasHooks = true;
  await flush();
  assert.match(at.sheet.introLineTwo, /now and later, but not your hooks\. Viewers follow each one/);
});
