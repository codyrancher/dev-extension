// Somebody whose access was removed reads who did it and why, as the administrator who removed it was told they would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, flush, mount, stub,
} from './sfc-mount-rig.mjs';

const REMOVED = 'Your access to Workbench was removed';
const KEPT = 'Your workspaces, conversations and notes are kept as they were. An administrator can give you access again, and this page opens Workbench when they do.';

/** The gate over what checkAccess answers, asked again by `next`. */
async function gate(t, answer) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const at = { answer };
  const Gate = compile('components/AccessGate.vue', {
    ...Object.fromEntries(['Card', 'Row', 'Stack', 'UiHeading', 'UiLink', 'UiSkeleton', 'UiText', 'SetupAction'].map((name) => [name, stub(name)])),
    checkAccess: async() => {
      if (at.answer instanceof Error) {
        throw at.answer;
      }

      return at.answer;
    },
  });
  const { host, unmount } = mount(() => Vue.h(Gate));

  t.after(unmount);
  await flush(8);
  const words = () => [...host.querySelectorAll('[data-testid="dev-no-access"] [data-stub="UiHeading"], [data-testid="dev-no-access"] [data-stub="UiText"]')].map((el) => el.textContent.trim());

  return {
    words,
    checking: () => !!host.querySelector('[data-testid="dev-access-checking"]'),
    why:      () => host.querySelector('[data-testid="dev-access-why"]')?.textContent.trim() || '',
    next:     async(answered) => {
      at.answer = answered;
      t.mock.timers.tick(30_000);
      await flush(8);
    },
  };
}

test('who removed it and why come first, then what is kept', async(t) => {
  const page = await gate(t, {
    allowed: false, removed: true, removedBy: 'Alex Chen', removedReason: 'The project ended',
  });

  assert.equal(page.why(), 'Alex Chen removed it: “The project ended”');
  assert.deepEqual(page.words(), [REMOVED, 'Alex Chen removed it: “The project ended”', KEPT]);
});

test('neither heading is said before the first answer', async(t) => {
  let answer;
  const page = await gate(t, new Promise((resolve) => {
    answer = resolve;
  }));

  assert.deepEqual([page.checking(), page.words()], [true, []]);
  answer({ allowed: false, removed: true });
  await flush(8);
  assert.deepEqual([page.checking(), page.words()], [false, [REMOVED, KEPT]]);
  await page.next({ allowed: false });
  assert.equal(page.checking(), false, 'only the first look is waited for');
});

test('without a first answer the page says that there is no access yet, and does not wait on', async(t) => {
  const page = await gate(t, new Error('no answer'));

  assert.equal(page.checking(), false);
  assert.equal(page.words()[0], 'You don\'t have access to Workbench yet');
});

test('a removal without a name is an administrator\'s, and one without a reason says only what is kept', async(t) => {
  const page = await gate(t, {
    allowed: false, removed: true, removedBy: '', removedReason: 'The project ended',
  });

  assert.equal(page.why(), 'An administrator removed it: “The project ended”');
  await page.next({
    allowed: false, removed: true, removedBy: 'Alex Chen', removedReason: '',
  });
  assert.equal(page.why(), '');
  assert.deepEqual(page.words(), [REMOVED, KEPT]);
});

test('an answer that does not know, or none, leaves what was said; one that knows of no removal takes it back', async(t) => {
  const page = await gate(t, {
    allowed: false, removed: true, removedBy: 'Alex Chen', removedReason: 'The project ended',
  });

  await page.next({ allowed: false });
  assert.equal(page.why(), 'Alex Chen removed it: “The project ended”');
  await page.next(new Error('no answer'));
  assert.equal(page.why(), 'Alex Chen removed it: “The project ended”');
  await page.next({ allowed: false, removed: false });
  assert.equal(page.why(), '');
  assert.equal(page.words()[0], 'You don\'t have access to Workbench yet');
});
