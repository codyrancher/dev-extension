// The How it works sheet's story (trust-story.mjs): whole, in the workspace page's own stages, pointing at itself
// correctly, drawable, and reading the skills repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TRUST_FLOWS, TRUST_KEY, TRUST_HUES, trustFlow, trustFlowForKind, trustStepForStage, trustStageOf, trustSkillNames, trustSkillsKnown, trustSkillsMissing, trustIcons, skillWords, SKILL_DESCRIPTION_MAX
} from '../trust-story.mjs';
import { STAGE_LABELS } from '../stage-derive.mjs';

/** The workspace page's stages, in its stepper's order (workspace-rail's stepsFor). */
const STAGES = {
  fix:    ['assess', 'code', 'draft', 'review', 'feedback', 'approved', 'merged'],
  review: ['agent', 'findings', 'submitted', 'response', 'approved', 'merged'],
};

/**
 * The icon font the host Rancher draws (2.16.0, read from its stylesheets on 2026-12-03): an icon the story names
 * outside it is an empty square. `icon-list` and `icon-picture` are not in it.
 */
const HOST_ICONS = new Set(('icon-actions icon-ai icon-alert icon-anchor icon-apps icon-archive icon-backup icon-checkmark icon-chevron-down '
  + 'icon-chevron-left icon-chevron-right icon-chevron-up icon-close icon-code icon-comment icon-commit icon-compass icon-copy icon-delete '
  + 'icon-document icon-download icon-edit icon-error icon-external-link icon-file icon-flask icon-folder icon-fork icon-gear icon-git '
  + 'icon-github icon-globe icon-hide icon-history icon-home icon-info icon-keyboard icon-list-flat icon-list-grouped icon-lock icon-menu '
  + 'icon-minus icon-pause icon-pin icon-play icon-plus icon-refresh icon-search icon-send icon-show icon-snapshot icon-star icon-stop '
  + 'icon-terminal icon-trash icon-upload icon-user icon-user-check icon-warning').split(' '));

/** Every string anywhere in a value. */
function strings(value, out = []) {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    value.forEach((v) => strings(v, out));
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach((v) => strings(v, out));
  }

  return out;
}

test('two flows, a fix and a review, each with four numbers, a real one, six tiles and the journey', () => {
  assert.deepEqual(TRUST_FLOWS.map((f) => f.id), ['fix', 'review']);
  for (const f of TRUST_FLOWS) {
    assert.ok(f.hero.title && f.hero.lede && f.hero.eyebrow, `${ f.id }: the hero says its claim`);
    assert.equal(f.hero.stats.length, 4, `${ f.id }: four numbers back the claim`);
    assert.equal(f.evidence.length, 6, `${ f.id }: six tiles, two rows of three`);
    assert.ok(f.proof?.example && f.proof?.record, `${ f.id }: a real one, and the record`);
  }
});

test('the rail is the workspace page\'s own stages, named and numbered as its stepper has them', () => {
  for (const [flow, keys] of Object.entries(STAGES)) {
    const rows = trustFlow(flow).journey.filter((j) => j.kind === 'milestone');

    assert.deepEqual(rows.map((r) => r.stage), keys, `${ flow }: every stage, in order`);
    rows.forEach((r, i) => {
      assert.equal(r.title, STAGE_LABELS[r.stage], `${ flow } ${ r.stage }: the stepper's own name`);
      assert.equal(r.marker, String(i + 1), `${ flow } ${ r.stage }: the stepper's own number`);
      assert.equal(r.meta, `Stage ${ i + 1 } of ${ keys.length }`);
    });
  }
});

test('every item sits under its own stage, and is whole for its kind', () => {
  for (const f of TRUST_FLOWS) {
    const ids = f.journey.map((j) => j.id);
    let at = '';

    assert.equal(new Set(ids).size, ids.length, `${ f.id }: ids are unique`);
    for (const j of f.journey) {
      assert.ok(['milestone', 'person', 'step'].includes(j.kind), `${ j.id }: a known kind`);
      assert.ok(j.title && j.text, `${ j.id }: a title and a sentence`);
      if (j.kind === 'milestone') {
        at = j.stage;
      } else {
        assert.equal(j.stage, at, `${ j.id } sits under the stage it says`);
        assert.ok(j.icon, `${ j.id }: its mark's icon`);
      }
      if (j.kind === 'step') {
        assert.ok(j.skills?.length && j.skills.every((n) => /^my-[a-z0-9-]+$/.test(n)), `${ j.id }: the skills it follows, as the repository spells them`);
        assert.ok(j.rule, `${ j.id }: its rule`);
        assert.ok(j.how?.length, `${ j.id }: how exactly`);
        assert.ok(j.evidence?.length && j.evidence.every((e) => e.icon && e.label && e.where), `${ j.id }: what it leaves, and where`);
        assert.ok(!/stage/i.test(j.meta), `${ j.id }: a step of the agent's never wears a stage's label`);
      }
      if (j.kind === 'person') {
        assert.equal(j.meta, 'You', `${ j.id }: a step of yours says so`);
      }
    }
  }
});

test('a workspace\'s stage lands on that stage\'s own row, Submitted included', () => {
  for (const [flow, keys] of Object.entries(STAGES)) {
    for (const key of keys) {
      assert.equal(trustStepForStage(flow, key), `${ flow }-stage-${ key }`, `${ flow } at ${ key }`);
    }
  }
  assert.equal(trustStepForStage('review', 'submitted'), 'review-stage-submitted', 'not Your pass: that is done by then');
  assert.equal(trustStepForStage('fix', 'nonsense'), '');
});

test('every tile goes to a step of its own flow, and says which stage it is at', () => {
  for (const f of TRUST_FLOWS) {
    const ids = new Set(f.journey.map((j) => j.id));

    for (const e of f.evidence) {
      assert.ok(ids.has(e.step), `${ f.id } tile ${ e.id } goes to ${ e.step }`);
      assert.ok(TRUST_HUES.includes(e.hue), `${ e.id }: a hue the tile can draw`);
      assert.ok(trustStageOf(f.id, e.step)?.kind === 'milestone', `${ e.id }: its step is under a stage`);
    }
  }
});

test('every icon the story draws is in the host Rancher\'s font', () => {
  for (const icon of trustIcons()) {
    assert.ok(HOST_ICONS.has(icon), `${ icon } is drawn by the host's font`);
  }
  assert.deepEqual(TRUST_KEY.map((k) => k.variant), ['milestone', 'step', 'person'], 'the key shows each kind of mark');
});

test('a workspace kind picks its story; an unknown flow is the fix', () => {
  assert.equal(trustFlowForKind('review'), 'review');
  assert.equal(trustFlowForKind('fix'), 'fix');
  assert.equal(trustFlowForKind('jira'), 'fix');
  assert.equal(trustFlow('nope').id, 'fix');
});

test('the fix names the skills my-issue-fix hands to, and the review my-pr-full-review\'s', () => {
  const fix = trustSkillNames('fix');
  const review = trustSkillNames('review');

  for (const name of ['my-issue-assess', 'my-issue-reproduce', 'my-root-cause-analysis', 'my-issue-fix', 'my-code-issue-refinement', 'my-fix-verify', 'my-fix-verify-tests', 'my-fix-verify-side-effects', 'my-fix-demonstrate', 'my-commit-create', 'my-pr-create', 'my-pr-address-feedback']) {
    assert.ok(fix.includes(name), `fix: ${ name }`);
  }
  for (const name of ['my-pr-full-review', 'my-pr-demo-issue', 'my-pr-demo-changes', 'my-pr-review-acceptance-criteria', 'my-pr-review', 'my-pr-review-test-coverage', 'my-pr-comment-verify', 'my-pr-comment-preexisting', 'my-pr-review-new-commits']) {
    assert.ok(review.includes(name), `review: ${ name }`);
  }
  assert.equal(new Set(fix).size, fix.length, 'each once');
});

test('the skills repository: present with their own words, missing said by name, unread counts as present', () => {
  const all = trustSkillNames('review').map((name) => ({ name, description: `${ name } does its part.` }));
  const lacking = { repo: 'acme/team-skills', skills: all.filter((s) => s.name !== 'my-pr-comment-verify') };

  assert.deepEqual(trustSkillsMissing('review', { skills: all }), []);
  assert.deepEqual(trustSkillsMissing('review', lacking), ['my-pr-comment-verify']);
  assert.deepEqual(trustSkillsMissing('review', null), [], 'nothing is missing before it is known');
  assert.deepEqual(trustSkillsKnown('review', null)['my-pr-review'], { present: true, description: '' });
  assert.deepEqual(trustSkillsKnown('review', lacking)['my-pr-review'], { present: true, description: 'my-pr-review does its part.' });
  assert.deepEqual(trustSkillsKnown('review', lacking)['my-pr-comment-verify'], { present: false, description: '' });
});

test('the copy keeps the house style: no em dash, straight quotes, no ISO dates', () => {
  for (const text of strings([TRUST_FLOWS, TRUST_KEY])) {
    assert.ok(!text.includes('—'), `no em dash: ${ text }`);
    assert.ok(!/[‘’“”]/.test(text), `straight quotes: ${ text }`);
    assert.ok(!/\b\d{4}-\d{2}-\d{2}\b/.test(text), `a date in words: ${ text }`);
  }
});

test('the record adds up, is a dated snapshot, and links to where it can be checked', () => {
  const { proof } = trustFlow('fix');
  const [opened, merged, open, closed] = /(\d+) pull requests.*?(\d+) merged, (\d+) open, (\d+) closed/.exec(proof.record.intro).slice(1).map(Number);

  assert.equal(merged + open + closed, opened, 'merged, open and closed make the total');
  assert.match(proof.record.asOf, /^A snapshot from /);
  assert.match(proof.record.search, /^https:\/\/github\.com\/rancher\/dashboard\/pulls\?q=/);
  assert.equal(trustFlow('fix').hero.stats[0].value, String(merged), 'the hero\'s number is the record\'s');
  for (const f of TRUST_FLOWS) {
    assert.equal(f.proof.example.repo, 'rancher/dashboard');
  }
});

test('a skill\'s description dev-api cut at its limit ends at a whole word with an ellipsis, never mid-word', () => {
  const cut = 'Record a video that reproduces this project\'s original issue. Identifies the issue from the project context, brings the sidecars up, iterates against the live Rancher UI until the bug triggers, then captures one clean scripted recording into /workspace/artifacts/reproduce. Use when asked to reproduc';

  assert.equal(cut.length, SKILL_DESCRIPTION_MAX);
  assert.equal(skillWords(cut), cut.slice(0, cut.lastIndexOf(' ')) + '…');
  assert.match(skillWords(cut), /asked to…$/);
  assert.equal(skillWords('A short one.'), 'A short one.');
  assert.equal(skillWords(''), '');
  // The sheet's quotes go through it
  const flow = TRUST_FLOWS[0].id;
  const name = trustSkillNames(flow)[0];

  assert.match(trustSkillsKnown(flow, { skills: [{ name, description: cut }] })[name].description, /…$/);
});

