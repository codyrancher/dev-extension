// Guided tours as data (tour-format.mjs): what a tour may hold, what it may do to the page, and how its words are read.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readTour, tourPath, tourText, tourSeconds, tourPlaysIn, TOUR_FORMAT, TOUR_LIMITS
} from '../tour-format.mjs';

const tour = (over = {}) => ({
  format: TOUR_FORMAT,
  id:     'how-it-works',
  title:  'How it works',
  steps:  [
    {
      id: 'why', title: 'How it works', story: { from: 'Before.', did: 'After.' }, go: '/dev/c/_/my-work', seconds: 30,
    },
    {
      id:      'open',
      title:   'The button',
      body:    '**How it works**, in the header.',
      target:  '[data-testid="my-work-trust-open"]',
      seconds: 15,
    },
    {
      id:     'hero',
      title:  'The claim',
      body:   'First the claim.',
      do:     [{ click: '[data-testid="my-work-trust-open"]', unless: '[data-testid="trust-sheet"]' }, { scroll: '[data-testid="trust-hero"]', to: 'top' }],
      target: [{ all: ['[data-testid="trust-hero"]', '[data-testid="trust-proof"] > h3'] }, { text: 'Back to My Work', role: 'button', in: '[data-testid="trust-sheet"]' }],
    },
  ],
  ...over,
});

test('a well-formed tour reads whole, with nothing it does not know', () => {
  const { tour: t, problems } = readTour({ ...tour(), extra: 'dropped', steps: tour().steps.map((s) => ({ ...s, enter: 'code' })) });

  assert.deepEqual(problems, []);
  assert.equal(t.channel, 'any');
  assert.equal(t.steps.length, 3);
  assert.equal('extra' in t, false);
  assert.equal(t.steps.some((s) => 'enter' in s), false);
  assert.deepEqual(t.steps[2].do[0], { click: '[data-testid="my-work-trust-open"]', unless: '[data-testid="trust-sheet"]' });
  assert.deepEqual(t.steps[2].target[1], { text: 'Back to My Work', in: '[data-testid="trust-sheet"]', role: 'button' });
  assert.equal(tourSeconds(t), 45);
});

test('a path stays inside the dashboard', () => {
  for (const ok of ['/dev/c/_/my-work', '/home', '/c/local/explorer?q=1#x']) {
    assert.equal(tourPath(ok), ok);
  }
  for (const bad of ['https://example.com', '//example.com/x', 'javascript:alert(1)', '/javascript:x', 'dev/c/_/x', '/a b', '/a\\b', '']) {
    assert.equal(tourPath(bad), '', bad);
  }
});

test('a step can only do what the list allows, and never press Enter', () => {
  const bad = (action) => readTour(tour({ steps: [{ id: 'a', title: 'A', body: 'x', do: [action] }] })).problems;

  assert.match(bad({ eval: 'x' }).join(), /one of click/);
  assert.match(bad({ click: 'a', hover: 'b' }).join(), /one of click/);
  assert.match(bad({ key: 'Enter' }).join(), /not one of Escape/);
  assert.match(bad({ pause: 10000 }).join(), /pause is 0 to/);
  assert.match(bad({ click: { all: ['a', 'b'] } }).join(), /one element/);
  assert.match(bad({ type: 'words' }).join(), /type is/);
  assert.match(bad({ scroll: 'a', to: 'bottom' }).join(), /top or center/);
  assert.deepEqual(bad({ key: 'Escape', if: '[role="dialog"]' }), []);
  assert.deepEqual(bad({ type: 'fleet', into: 'input[type="search"]' }), []);
});

test('a selector is a selector, child combinators included, never markup or a style block', () => {
  const problems = (target) => readTour(tour({ steps: [{ id: 'a', title: 'A', body: 'x', target }] })).problems;

  assert.deepEqual(problems('ul > li:first-child'), []);
  assert.match(problems('<img src=x>').join(), /not a selector/);
  assert.match(problems('a { color: red }').join(), /not a selector/);
  assert.match(problems(['a', 'b', 'c', 'd', 'e', 'f', 'g']).join(), /1 to 6 spotlights/);
});

test('the story is the first step\'s alone, and every other step has words', () => {
  const second = readTour(tour({ steps: [{ id: 'a', title: 'A', body: 'x' }, { id: 'b', title: 'B', story: { from: 'x', did: 'y' } }] }));

  assert.match(second.problems.join(), /only the first step tells the story/);
  assert.match(readTour(tour({ steps: [{ id: 'a', title: 'A' }] })).problems.join(), /step 1 body: no words/);
  assert.match(readTour(tour({ steps: [{ id: 'a', title: 'A', story: { from: 'x' } }] })).problems.join(), /story.did: no words/);
});

test('ids are slugs and unique, and the limits hold', () => {
  assert.match(readTour(tour({ id: 'How It Works' })).problems.join(), /id "How It Works"/);
  assert.match(readTour(tour({ steps: [{ id: 'a', title: 'A', body: 'x' }, { id: 'a', title: 'B', body: 'y' }] })).problems.join(), /used twice/);
  assert.match(readTour(tour({ steps: [{ id: 'a', title: 'A', body: 'x'.repeat(TOUR_LIMITS.text + 1) }] })).problems.join(), /at most 1200/);
  assert.match(readTour(tour({ steps: [] })).problems.join(), /1 to 40 steps/);
  assert.match(readTour(tour({ format: 2 })).problems.join(), /format is 1/);
  assert.match(readTour(tour({ channel: 'beta' })).problems.join(), /channel "beta"/);
  assert.match(readTour(tour({ credits: { dev: 'one' } })).problems.join(), /credits.dev/);
  assert.equal(readTour('{}').tour, null);
});

test('a Live tour plays only in a Live tab, a stable one only in a stable tab', () => {
  assert.equal(tourPlaysIn({ channel: 'live' }, 'live'), true);
  assert.equal(tourPlaysIn({ channel: 'live' }, 'stable'), false);
  assert.equal(tourPlaysIn({ channel: 'stable' }, 'live'), false);
  assert.equal(tourPlaysIn({ channel: 'any' }, 'live'), true);
});

test('a card\'s words: paragraphs, lists, bold and code, and nothing else read as markup', () => {
  assert.deepEqual(tourText('One **two** `three`.\n\n- a\n- **b**\n\n<b>no</b>'), [
    { kind: 'p', parts: [{ text: 'One ' }, { text: 'two', bold: true }, { text: ' ' }, { text: 'three', code: true }, { text: '.' }] },
    { kind: 'list', items: [[{ text: 'a' }], [{ text: 'b', bold: true }]] },
    { kind: 'p', parts: [{ text: '<b>no</b>' }] },
  ]);
  assert.deepEqual(tourText('a line\nthe same paragraph'), [{ kind: 'p', parts: [{ text: 'a line the same paragraph' }] }]);
  assert.deepEqual(tourText(''), []);
});

test('a tour\'s end puts the page back with a go and actions, read as a step\'s are', () => {
  const end = { go: '/dev/c/_/my-work', do: [{ click: '[data-testid="trust-close"]', if: '[data-testid="trust-sheet"]' }] };

  assert.deepEqual(readTour(tour({ end })).tour.end, end);
  assert.equal('end' in readTour(tour()).tour, false);
  assert.match(readTour(tour({ end: { do: [{ key: 'Enter' }] } })).problems.join(), /end action 1: key "Enter"/);
  assert.match(readTour(tour({ end: { go: 'https://example.com' } })).problems.join(), /end: go/);
  assert.match(readTour(tour({ end: 'close' })).problems.join(), /end is \{ go, do \}/);
});


test('a step may say in words what it needs when that is not on the page; a player that does not know it drops it', () => {
  const words = 'No Harvester or Longhorn docs card is on the board.';
  const { tour: t, problems } = readTour(tour({ steps: [{ id: 'a', title: 'A', body: 'x', missing: `  ${ words } ` }] }));

  assert.deepEqual(problems, []);
  assert.equal(t.steps[0].missing, words);
  assert.equal('missing' in readTour(tour()).tour.steps[1], false, 'none unless given');
  for (const bad of ['', '   ', 'two\nlines', 'x'.repeat(TOUR_LIMITS.missing + 1), 3]) {
    assert.match(readTour(tour({ steps: [{ id: 'a', title: 'A', body: 'x', missing: bad }] })).problems.join(), /step 1 missing: one line of 1 to 200 characters/, JSON.stringify(bad));
  }
});

test('a step may give words for each thing that can give up: its target, and what each of its actions needs', () => {
  const STRIP = '[data-testid="next-up-filter"] [role="tab"]';
  const step = (missing) => ({
    id: 'a', title: 'A', body: 'x', do: [{ wait: STRIP }, { click: { text: 'Edit actions…', role: 'menuitem' } }, { type: '', into: '#f' }], target: '#t', missing,
  });
  const words = { target: 'No docs card.', [STRIP]: 'The board has not drawn yet.', 'Edit actions…': 'No Edit actions… item.', '#f': 'No filter.' };
  const { tour: t, problems } = readTour(tour({ steps: [step(words)] }));

  assert.deepEqual(problems, []);
  assert.deepEqual(t.steps[0].missing, words);
  assert.match(readTour(tour({ steps: [step({ '#nope': 'x' })] })).problems.join(), /step 1 missing: "#nope" is not what the step points at \("target"\) or a selector or words one of its actions needs/, 'a word for something the step does not do is caught');
  assert.match(readTour(tour({ steps: [step({ target: 'two\nlines' })] })).problems.join(), /step 1 missing "target": one line of 1 to 200 characters/);
  assert.match(readTour(tour({ steps: [step({})] })).problems.join(), /^$/, 'none at all is no words');
});
