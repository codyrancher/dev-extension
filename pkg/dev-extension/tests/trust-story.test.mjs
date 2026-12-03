// The trust sheet's story (trust-story.mjs): whole, pointing at itself correctly, and reading the skills repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TRUST_FLOWS, TRUST_PRINCIPLES, TRUST_HUES, trustFlow, trustFlowForKind, trustStepForStage, trustSkillNames, trustNumbers, trustSkillsKnown, trustSkillsMissing
} from '../trust-story.mjs';

const STAGES = {
  fix:    ['assess', 'code', 'draft', 'review', 'feedback', 'approved', 'merged'],
  review: ['agent', 'findings', 'submitted', 'response', 'approved', 'merged'],
};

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

test('two flows, a fix and a review, each with a hero of four numbers, nine tiles and a journey', () => {
  assert.deepEqual(TRUST_FLOWS.map((f) => f.id), ['fix', 'review']);
  for (const f of TRUST_FLOWS) {
    assert.ok(f.hero.title && f.hero.lede && f.hero.eyebrow, `${ f.id }: the hero says its claim`);
    assert.equal(f.hero.stats.length, 4, `${ f.id }: four numbers back the claim`);
    assert.equal(f.evidence.length, 9, `${ f.id }: nine tiles, three rows of three`);
    assert.ok(f.journey.length > 8, `${ f.id }: the whole journey`);
  }
});

test('every journey item is whole for its kind, and its id is its own', () => {
  for (const f of TRUST_FLOWS) {
    const ids = f.journey.map((j) => j.id);

    assert.equal(new Set(ids).size, ids.length, `${ f.id }: ids are unique`);
    for (const j of f.journey) {
      assert.ok(['milestone', 'person', 'step'].includes(j.kind), `${ j.id }: a known kind`);
      assert.ok(j.title && j.text && j.stage, `${ j.id }: a title, a sentence and a stage`);
      if (j.kind === 'step') {
        assert.ok(j.skills?.length, `${ j.id }: names the skill it follows`);
        assert.ok(j.skills.every((n) => /^my-[a-z0-9-]+$/.test(n)), `${ j.id }: skill names as the repository spells them`);
        assert.ok(j.how?.length, `${ j.id }: says how exactly`);
        assert.ok(j.evidence?.length, `${ j.id }: says what it leaves`);
        assert.ok(j.evidence.every((e) => e.icon && e.label), `${ j.id }: each piece of evidence has an icon and a label`);
        assert.ok(j.gate, `${ j.id }: says where it stops`);
      } else {
        assert.ok(j.icon && j.meta, `${ j.id }: a Workbench mark has its icon and says where it is`);
      }
    }
  }
});

test('the journey starts with your press and ends with yours', () => {
  for (const f of TRUST_FLOWS) {
    assert.equal(f.journey[0].kind, 'milestone', `${ f.id }: starts in the Workbench`);
    assert.equal(f.journey.at(-1).kind, 'person', `${ f.id }: the last step is the person's`);
  }
});

test('every tile goes to a step of its own flow', () => {
  for (const f of TRUST_FLOWS) {
    const ids = new Set(f.journey.map((j) => j.id));

    for (const e of f.evidence) {
      assert.ok(ids.has(e.step), `${ f.id } tile ${ e.id } goes to ${ e.step }`);
      assert.ok(TRUST_HUES.includes(e.hue), `${ e.id }: a hue the tile can draw`);
      assert.ok(/^icon-/.test(e.icon), `${ e.id }: an icon class`);
    }
  }
  for (const p of TRUST_PRINCIPLES) {
    assert.ok(TRUST_HUES.includes(p.hue) && /^icon-/.test(p.icon), `${ p.title }: drawable`);
  }
});

test('every stage a workspace can be at lands on a step of its flow', () => {
  for (const [flow, stages] of Object.entries(STAGES)) {
    const ids = new Set(trustFlow(flow).journey.map((j) => j.id));

    for (const stage of stages) {
      const at = trustStepForStage(flow, stage);

      assert.ok(ids.has(at), `${ flow } at ${ stage } lands on ${ at || 'nothing' }`);
    }
  }
  assert.equal(trustStepForStage('fix', 'assess'), 'fix-start', 'Assess is where you press Fix it');
  assert.equal(trustStepForStage('fix', 'merged'), 'fix-merge', 'Merged is Approved\'s step');
  assert.equal(trustStepForStage('review', 'submitted'), 'review-pass', 'Submitted is Your pass\'s step');
  assert.equal(trustStepForStage('review', 'nonsense'), '', 'an unknown stage lands nowhere');
});

test('a workspace kind picks its story; an unknown flow is the fix', () => {
  assert.equal(trustFlowForKind('review'), 'review');
  assert.equal(trustFlowForKind('fix'), 'fix');
  assert.equal(trustFlowForKind('jira'), 'fix');
  assert.equal(trustFlow('nope').id, 'fix');
});

test('the skills\' steps are numbered in order; the Workbench\'s marks are not', () => {
  const n = trustNumbers('fix');

  assert.equal(n['fix-assess'], 1);
  assert.equal(n['fix-reproduce'], 2);
  assert.equal(n['fix-start'], undefined);
  assert.equal(n['fix-ready'], undefined);
  assert.deepEqual(Object.values(n), Object.values(n).map((_, i) => i + 1), 'one to N with no gap');
});

test('the fix names the skills my-issue-fix hands to, and the review my-pr-full-review\'s', () => {
  const fix = trustSkillNames('fix');
  const review = trustSkillNames('review');

  for (const name of ['my-issue-assess', 'my-issue-reproduce', 'my-root-cause-analysis', 'my-issue-fix', 'my-code-issue-refinement', 'my-fix-verify', 'my-fix-verify-tests', 'my-fix-verify-side-effects', 'my-fix-demonstrate', 'my-commit-create', 'my-pr-create', 'my-pr-address-feedback']) {
    assert.ok(fix.includes(name), `fix: ${ name }`);
  }
  for (const name of ['my-pr-full-review', 'my-pr-demo-issue', 'my-pr-demo-changes', 'my-pr-review-acceptance-criteria', 'my-pr-review', 'my-pr-comment-verify', 'my-pr-comment-preexisting', 'my-pr-review-new-commits']) {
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

test('the copy keeps the house style: no em dash, straight quotes', () => {
  for (const text of strings([TRUST_FLOWS, TRUST_PRINCIPLES])) {
    assert.ok(!text.includes('—'), `no em dash: ${ text }`);
    assert.ok(!/[‘’“”]/.test(text), `straight quotes: ${ text }`);
  }
});

test('the proof is dated and links to where it can be checked', () => {
  const { proof } = trustFlow('fix');

  assert.match(proof.record.asOf, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(proof.record.search, /^https:\/\/github\.com\/rancher\/dashboard\/pulls\?q=/);
  assert.equal(proof.example.repo, 'rancher/dashboard');
  assert.equal(trustFlow('review').proof, null, 'the review tells no record it has not counted');
});
