// A guided tour's step on the page (tour-step.mjs, played by tour-play.ts): it never keeps Next off without a word, and
// when what it waits for never shows it gives up after TOUR_FIND_MS and says in words what is missing, and only that
// (tours-screen review round 1, item 3: a step's one sentence was said for every way it could fail).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  runTourStep, tourWaitFor, tourMissingLine, tourTargetDetail, TourMissing, TOUR_FIND_MS, TOUR_LOOKING_MS, TOUR_RESUME_FIND_MS, TOUR_MISSING_WORDS,
  TOUR_SETUP_MISSING
} from '../tour-step.mjs';

class Cancelled extends Error {}

/**
 * The page and the clock as a step sees them, on a clock that moves only when the step waits. `page` is what is on the
 * page: a Set of the selectors that show, and the target (or null). A `wait` action waits as tour-play.ts's does.
 */
function stage(page = { shows: new Set(), target: null }) {
  let t = 0;
  const timers = [];
  const seen = { looking: null, revealed: null, went: [], acted: [] };
  const io = {
    now:   () => t,
    pause: async(ms) => {
      t += ms;
      for (const timer of timers.filter((x) => !x.done && x.at <= t)) {
        timer.done = true;
        timer.fn();
      }
    },
    after: (ms, fn) => {
      const timer = { at: t + ms, fn, done: false };

      timers.push(timer);

      return () => {
        timer.done = true;
      };
    },
    alive:     () => {
      if (page.moved) {
        throw new Cancelled();
      }
    },
    cancelled: (e) => e instanceof Cancelled,
    looking:   () => {
      seen.looking = t;
    },
    go: async(path) => {
      seen.went.push(path);
      await io.pause(350);
    },
    act: async(a) => {
      seen.acted.push(a);
      if (a.wait && !(await tourWaitFor(() => page.shows.has(a.wait), io, io.findMs || TOUR_FIND_MS))) {
        throw new TourMissing(`wait ${ a.wait } did not show`, { verb: 'wait', need: a.wait });
      }
      if (a.click && !(await tourWaitFor(() => page.shows.has(a.click.text || a.click), io, io.findMs || TOUR_FIND_MS))) {
        throw new TourMissing(`click: nothing to click: ${ a.click.text || a.click }`, { verb: 'click', need: a.click });
      }
    },
    target: () => page.target,
    reveal: (el) => {
      seen.revealed = el;
    },
  };

  return { io, seen, at: () => t };
}

const DOCS = ':is([data-next-up-key^="docs:harvester/harvester#"],[data-next-up-key^="docs:longhorn/longhorn#"]) [data-testid="next-up-primary"]';
const STRIP = '[data-testid="next-up-filter"] [role="tab"]';
const MENU = '[data-testid="next-up-menu-url"]';
const NO_CARD = 'No Harvester or Longhorn docs card is on the board.';

test('a wait that never matches gives up after TOUR_FIND_MS, saying the tour\'s words for that wait, and the step is done', async() => {
  const { io, seen, at } = stage();
  const step = {
    go: '/dev/c/_/my-work', do: [{ wait: STRIP }], target: [DOCS], missing: { target: NO_CARD, [STRIP]: 'My Work\'s board has not drawn its tabs yet.' },
  };
  const shown = await runTourStep(step, io);

  assert.equal(shown.error, 'My Work\'s board has not drawn its tabs yet.', 'the tour\'s own words for what gave up, on the card');
  assert.equal(shown.detail, `wait ${ STRIP } did not show`, 'the selector goes to the check, not the card');
  assert.ok(at() >= 350 + TOUR_FIND_MS, 'it waited the whole time first');
  assert.ok(at() <= 350 + TOUR_FIND_MS + 200, 'and gave up right after');
  assert.ok(seen.looking >= TOUR_LOOKING_MS && seen.looking < TOUR_LOOKING_MS + 100, 'the card said it was looking a moment after the step began, its page change included');
  assert.equal(seen.revealed, null);
});

test('the target\'s words are said only when the target is what gave up, never for a wait or a press before it', async() => {
  // The docs card is on the board, but its arrow menu never opens (a phone draws a sheet instead): not "no docs card"
  for (const missing of [NO_CARD, { target: NO_CARD }]) {
    const menu = await runTourStep({ do: [{ wait: MENU }], target: [MENU], missing }, stage().io);

    assert.equal(menu.error, TOUR_MISSING_WORDS.wait, JSON.stringify(missing));
    const press = await runTourStep({ do: [{ click: { text: 'Edit actions…', role: 'menuitem' } }], target: [MENU], missing }, stage().io);

    assert.equal(press.error, '"Edit actions…" is not on the page, so this step cannot press it.');
    const target = await runTourStep({ target: [DOCS], missing }, stage().io);

    assert.equal(target.error, NO_CARD, 'and the target\'s words when it is the target');
    assert.equal(target.detail, `target ${ DOCS } did not show`, 'naming the target, for the check');
  }
  const own = await runTourStep({ do: [{ click: { text: 'Edit actions…' } }], missing: { 'Edit actions…': 'The arrow menu has no Edit actions… item.' } }, stage().io);

  assert.equal(own.error, 'The arrow menu has no Edit actions… item.', 'words for a press by words, keyed by its words');
});

test('with no words of the tour\'s own, the player\'s words for that kind of thing, never a selector', async() => {
  const waitStep = await runTourStep({ do: [{ wait: DOCS }] }, stage().io);

  assert.equal(waitStep.error, TOUR_MISSING_WORDS.wait);
  assert.doesNotMatch(waitStep.error, /data-|\[|#/);
  const pressStep = await runTourStep({ do: [{ click: DOCS }] }, stage().io);

  assert.equal(pressStep.error, TOUR_MISSING_WORDS.click);
  const targetStep = await runTourStep({ target: [DOCS] }, stage().io);

  assert.equal(targetStep.error, TOUR_MISSING_WORDS.target);
  const { io } = stage();

  io.go = async(path) => {
    throw new TourMissing(`the dashboard is not ready to open ${ path }`, { verb: 'go', need: path });
  };
  const goStep = await runTourStep({ go: '/dev/c/_/my-work', missing: NO_CARD }, io);

  assert.equal(goStep.error, TOUR_MISSING_WORDS.go, 'a page not ready to open is not the target missing');
  io.go = async() => {
    throw new TypeError('x is not a function');
  };
  assert.equal((await runTourStep({ go: '/dev/c/_/my-work', missing: NO_CARD }, io)).error, TOUR_SETUP_MISSING, 'a fault says the step could not set up');
  assert.equal(tourMissingLine({ missing: '  ' }, { verb: 'target' }), TOUR_MISSING_WORDS.target, 'blank words are no words');
  assert.equal(tourMissingLine({ missing: { [STRIP]: 'Not drawn.' } }, { verb: 'wait', need: MENU }), TOUR_MISSING_WORDS.wait, 'another wait\'s words are not this one\'s');
  for (const words of Object.values(TOUR_MISSING_WORDS)) {
    assert.doesNotMatch(words, /—|data-|\[/);
  }
  assert.equal(tourTargetDetail([{ all: ['#a', { text: 'Save' }] }]), '#a + "Save"');
});

test('a step whose page is there shows at once, with nothing said and no looking line', async() => {
  const el = { id: 'card' };
  const { io, seen, at } = stage({ shows: new Set([DOCS]), target: el });
  const shown = await runTourStep({ go: '/dev/c/_/my-work', do: [{ wait: DOCS }], target: [DOCS] }, io);

  assert.deepEqual(shown, { error: '', detail: '' });
  assert.equal(seen.revealed, el);
  assert.equal(seen.looking, null, 'a quick step never says it is looking');
  assert.equal(at(), 350);
});

test('what shows while the step waits is found then, and the looking line came first', async() => {
  const page = { shows: new Set(), target: { id: 'late' } };
  const { io, seen } = stage(page);
  const later = io.pause;

  // It shows three seconds in, as a board that is still loading does
  io.pause = async(ms) => {
    await later(ms);
    if (io.now() >= 3000) {
      page.shows.add(DOCS);
    }
  };
  const shown = await runTourStep({ do: [{ wait: DOCS }], target: [DOCS] }, io);

  assert.deepEqual(shown, { error: '', detail: '' });
  assert.equal(seen.looking, TOUR_LOOKING_MS);
});

test('a step the run moved on from (another step, the end) is thrown on, never said', async() => {
  const page = { shows: new Set(), target: null, moved: false };
  const { io } = stage(page);
  const later = io.pause;

  io.pause = async(ms) => {
    await later(ms);
    page.moved = io.now() > 2000;
  };
  await assert.rejects(runTourStep({ do: [{ wait: DOCS }] }, io), Cancelled);
});

test('the looking timer stops once the step is done, however it ended', async() => {
  for (const page of [{ shows: new Set([DOCS]), target: null }, { shows: new Set(), target: null }]) {
    const { io } = stage(page);
    const after = io.after;
    let stopped = false;

    io.after = (ms, fn) => {
      const cancel = after(ms, fn);

      return () => {
        stopped = true;
        cancel();
      };
    };
    await runTourStep({ do: [{ wait: DOCS }] }, io);
    assert.equal(stopped, true);
  }
});

test('the step a tour resumes on after a reload waits TOUR_RESUME_FIND_MS, for its setup and for its target', async() => {
  // The board draws at 20 s: an ordinary step has given up by then, the resumed one finds it
  for (const findMs of [undefined, TOUR_RESUME_FIND_MS]) {
    const page = { shows: null, target: null };
    const { io, at } = stage(page);

    page.shows = { has: () => at() >= 20000 };
    io.findMs = findMs;
    const setup = await runTourStep({ do: [{ wait: '[data-testid="next-up-filter"] [role="tab"]' }] }, io);

    assert.equal(setup.error, findMs ? '' : TOUR_MISSING_WORDS.wait, `setup with ${ findMs || 'the usual' } ms`);
  }
  for (const findMs of [undefined, TOUR_RESUME_FIND_MS]) {
    const { io, at } = stage();

    io.findMs = findMs;
    io.target = () => (at() >= 20000 ? 'card' : null);
    const shown = await runTourStep({ target: [DOCS] }, io);

    assert.equal(shown.error, findMs ? '' : TOUR_MISSING_WORDS.target, `target with ${ findMs || 'the usual' } ms`);
  }
  assert.ok(TOUR_RESUME_FIND_MS > 20000);
});

// The card is a Vue template the rig in tests/tour-play.test.mjs does not draw: what it shows of the player's state.
test('the card turns Next on when the step is done, error or not, and says what the step said', () => {
  const read = (file) => readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
  const play = read('tour-play.ts');
  const card = read('components/tour/TourPlayer.vue');

  assert.match(play, /shown = await runTourStep\(step, \{/, 'every step is brought up by the rule tested above');
  assert.match(card, /:disabled="!state\.ready"\n\s+data-testid="tour-next"/, 'Next is off only while the step sets up');
  assert.match(card, /v-if="state\.looking && !state\.ready"[\s\S]{0,120}data-testid="tour-looking"\n\s+>\n\s+Looking for what this step shows on the page…/, 'while it sets up, the card says it is looking');
  assert.match(card, /v-if="state\.error"[\s\S]{0,80}data-testid="tour-error"\n\s+>\n\s+\{\{ state\.error \}\}/, 'what the step said, on the card');
  assert.ok(TOUR_FIND_MS === 8000 && TOUR_LOOKING_MS < TOUR_FIND_MS);
});
