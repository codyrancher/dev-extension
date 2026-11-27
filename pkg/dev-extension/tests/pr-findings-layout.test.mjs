// The PR view's findings layout (Next up's findings sheet, 2026-11-27; the designer's §7.1, the PM's A7.1,
// criteria 61, 62 and 66): four tabs over the view's own index, timeline, Files changed and Checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const pr = fs.readFileSync(new URL('../components/WorkspacePr.vue', import.meta.url), 'utf8');
const sheet = pr.slice(pr.indexOf('// ── Next up\'s findings sheet (2026-11-27)'), pr.indexOf('// ── end of Next up\'s findings sheet ──'));

test('the prop: `layout`, full by default, findings for Next up\'s sheet', () => {
  assert.match(pr, /layout\?: 'full' \| 'findings';/);
  assert.match(sheet, /const findingsLayout = computed\(\(\) => props\.layout === 'findings'\);/);
});

test('the findings layout\'s four tabs (their counts: check 10 below)', () => {
  assert.deepEqual([...sheet.matchAll(/id: '(findings|comments|code|ci)', label: '([^']+)'/g)].map((m) => [m[1], m[2]]), [
    ['findings', 'Findings'], ['comments', 'Comments'], ['code', 'Code'], ['ci', 'CI'],
  ]);
  // 32px tabs in the sheet (the allowed heights are 24/28/32; UiTabBar's default stays 36 for the full view).
  assert.match(pr, /<UiTabBar\n\s+size="sm"\n\s+:model-value="sheetTab"\n\s+:tabs="sheetTabs"/);
});

test('the tabs are places in the view, not views of their own: the index filter, the range, Checks', () => {
  assert.match(sheet, /if \(sheetTab\.value === 'findings'\) \{\n\s+tab\.value = 'conversation';\n\s+indexFilter\.value = 'pending';/);
  assert.match(sheet, /indexFilter\.value = since && commentsSince\.value \? 'since-review' : 'all';/);
  assert.match(sheet, /selectSinceReview\(\);\n\s+\} else \{\n\s+selectAllCommits\(\);/);
  assert.match(sheet, /tab\.value = 'checks';\n\s+openFirstFailingCheck\(\);/);
  assert.match(sheet, /filterEntries\(entries\.value, 'since-review', sinceReview\.value\)/);
  // The segments: Since your review and All, on Comments and on Code.
  assert.match(pr, /@click="pickSince\(sheetTab, true\)"/);
  assert.match(pr, /@click="pickSince\(sheetTab, false\)"/);
  // No other viewer: nothing new is imported for it, and the panels below are the same ones the full view draws.
  assert.doesNotMatch(sheet, /import |defineAsyncComponent|<[A-Z]\w+/);
});

test('the full layout\'s tabs are as they were', () => {
  const tabs = pr.slice(pr.indexOf('const tabs = computed(() => {'), pr.indexOf('\n});\n', pr.indexOf('const tabs = computed(() => {')));

  assert.deepEqual([...tabs.matchAll(/id: '(\w+)', label: '([^']+)'/g)].map((m) => m[1]), ['conversation', 'commits', 'checks', 'files']);
  assert.match(pr, /<UiTabBar\n\s+v-if="detail && !findingsLayout"\n\s+v-model="tab"\n\s+:tabs="tabs"/);
});

test('lazy: in the findings layout Checks\' runs and failures are read when CI is first pressed', () => {
  assert.match(pr, /if \(d\.meta\?\.headSha && runsKey !== readKeys\.runs && ciWanted\(\)\) \{/);
  assert.match(pr, /if \(detail\.value\?\.meta\?\.ci\?\.failing && !failures\.value && ciWanted\(\)\) \{/);
  assert.match(sheet, /function ciWanted\(\): boolean \{\n\s+return !findingsLayout\.value \|\| ciOpened\.value;/);
  assert.match(sheet, /if \(!ciOpened\.value\) \{\n\s+ciOpened\.value = true;\n\s+readExtras\(\);/);
});

// ── The findings view (findings.md, 2026-11-27, the person: "Findings is also super noisy") ──

const index = fs.readFileSync(new URL('../components/pr/PrIndex.vue', import.meta.url), 'utf8');
const view = pr.slice(pr.indexOf('<!-- Next up\'s findings view (findings.md'), pr.indexOf('aria-label="Your review, not submitted yet"'));
const logic = pr.slice(pr.indexOf('// One finding at a time (the designer\'s findings.md'), pr.indexOf('// ── end of Next up\'s findings sheet ──'));

test('check 1 and 4: one tab list, and no PR facts card, reviewers, index, filters or keyboard help in the sheet', () => {
  assert.match(pr, /<UiTabBar\n\s+v-if="detail && !findingsLayout"/, 'the full tab bar is not drawn in the sheet');
  assert.match(pr, /<UiModalHead\n\s+v-if="!findingsLayout"/);
  assert.match(pr, /v-if="reviewers && !findingsLayout"/);
  assert.match(pr, /:side-width="findingsLayout \? '0px' : '280px'"/);
  assert.match(pr, /<Box\n\s+v-if="!findingsLayout"\n\s+as="nav"\n\s+aria-label="Comments index"/);
  assert.match(pr, /<PrIndex\n\s+v-model:filter="indexFilter"\n\s+:compact="findingsLayout"/);
  assert.match(index, /<Row\n\s+v-if="!compact"\n\s+gap="1"\n\s+wrap\n\s+role="group"\n\s+aria-label="Which comments to list"/);
  assert.match(index, /v-if="!compact"\n\s+size="xs"\n\s+tone="muted"\n\s+>\n\s+J and K go/);
  assert.match(index, /v-if="!shown\.length && !compact"/);
  assert.doesNotMatch(view, /milestone|checklist|Merging is blocked|J and K|on GitHub|Unresolved|baseRef|headRef/);
  // The slim line: findings and to go, and CI as one word when failing.
  assert.match(pr, /data-testid="pr-findings-line"[\s\S]{0,300}to go/);
  assert.match(pr, /v-if="detail\.meta\?\.ci\?\.failing"[\s\S]{0,120}@click="pickSheetTab\('ci'\)"[\s\S]{0,40}CI failing/);
});

test('check 3: the sheet opens on the first unmarked finding, its Mark good focused', () => {
  assert.match(logic, /function openFindings\(\) \{\n\s+const i = firstUnmarked\(0\);/);
  assert.match(logic, /focusIn\('\[data-testid="pr-finding-mark"\]'\)/);
  assert.match(pr, /if \(sheetTab\.value === 'findings'\) \{\n\s+tab\.value = 'conversation';\n\s+indexFilter\.value = 'pending';\n\s+openFindings\(\);/);
  assert.match(pr, /if \(findingsLayout\.value && \(key === 'first:finding' \|\| key === 'verdict' \|\| key === 'your-review'\)\)/);
  // The description is under Comments, not on the Findings tab.
  assert.match(pr, /v-if="!\(findingsLayout && sheetTab === 'findings'\)"\n\s+as="article"[\s\S]{0,250}aria-label="Description"/);
  assert.match(pr, /v-if="!\(findingsLayout && sheetTab === 'findings'\)"\n\s+gap="0"\n\s+role="feed"/);
});

test('check 5: a one-line status, "Finding 1 of 6 · 5 marked good", with previous, a picker and next', () => {
  assert.match(view, /`Finding \$\{ findingAt \+ 1 \} of \$\{ findingList\.length \} · \$\{ approvedCount \} marked good`/);
  assert.match(view, /aria-label="Previous finding"/);
  assert.match(view, /aria-label="Next finding"/);
  assert.match(view, /:size="sheetNarrow \? 'md' : 'sm'"/);
  assert.match(view, /data-testid="pr-finding-picker"/);
});

test('check 6: one finding at a time, with at most six rows of code and the commented line marked', () => {
  assert.match(logic, /const findingRows = computed\(\(\) => \(finding\.value \? linesAround\(finding\.value\)\.slice\(0, 6\) : \[\]\)\);/);
  assert.match(view, /<UiCodeLines\n\s+v-if="findingRows\.length"\n\s+:rows="findingRows"/);
  assert.match(pr, /marked: \(side === 'LEFT' \? r\.oldN : r\.newN\) === c\.line/, 'linesAround marks the commented line, which UiCodeLines draws on --dev-code-hl-bg');
  assert.doesNotMatch(view, /<LocalComment/);
});

test('check 7: Mark good is the dev-api PUT alone, then on to the next unmarked within 300ms, with Undo', () => {
  assert.match(logic, /function markFinding\(\) \{[\s\S]*toggleApprove\(c\);[\s\S]*text: 'Marked good'[\s\S]*setTimeout\(\(\) => \(next >= 0 \? showFinding\(next\) : focusIn\('\[data-testid="pr-findings-post"\]'\)\), 150\);/);
  assert.match(pr, /const updated = await updateComment\(number\.value, c\.id, \{ status: next \}, repo\.value\);/, 'toggleApprove is the dev-api comment update');
  assert.doesNotMatch(logic.slice(logic.indexOf('function markFinding'), logic.indexOf('async function commitDiscard')), /submitReview|approvePr|ghWrite/);
});

test('check 8: Discard is behind the finding\'s ⋯, asks first, and has an Undo before the dev-api delete', () => {
  assert.match(logic, /const FINDING_MORE = \[\n\s+\{ id: 'discard', label: 'Discard'/);
  assert.doesNotMatch(view, />\s*Discard\s*</, 'no Discard button in the view itself');
  assert.match(logic, /async function discardFinding\(\) \{[\s\S]*await ask\(\{\n\s+title: 'Discard this finding\?'[\s\S]*setTimeout\(\(\) => commitDiscard\(c\), DISCARD_UNDO_MS\)[\s\S]*text: 'Discarded',/);
  assert.match(logic, /await deleteComment\(number\.value, c\.id, repo\.value\);/);
});

test('check 9: a pinned footer with the three verdicts and one primary that is never disabled', () => {
  // A spacer before it takes the room a short finding leaves, so it sits at the sheet's bottom on a phone.
  assert.match(pr, /<Spacer v-if="findingsLayout && detail" \/>\n\s+<Box\n\s+v-if="findingsLayout && detail"\n\s+safe-bottom[\s\S]{0,220}data-testid="pr-findings-footer"/);
  // No bottom padding in the sheet, so the footer meets the sheet's bottom edge; the safe area is the footer's own.
  assert.match(pr, /pad="4"\n\s+:flush-bottom="findingsLayout"/);
  const footer = pr.slice(pr.indexOf('data-testid="pr-findings-footer"'), pr.indexOf('<UiActionSheet\n          v-if="verdictSheet"'));

  assert.match(logic, /const VERDICT_CHOICES = \[\n\s+\{ value: 'postComments', label: 'Comment' \}, \{ value: 'shipWithComments', label: 'Approve' \}, \{ value: 'requestChanges', label: 'Request changes' \},/);
  assert.match(footer, /<UiRadioGroup\n\s+v-model="findingVerdict"\n\s+:options="VERDICT_CHOICES"\n\s+direction="horizontal"/);
  assert.equal((footer.match(/variant="primary"/g) || []).length, 1);
  assert.doesNotMatch(footer, /:disabled|disabled=/);
  assert.match(footer, /findingsToGo \? `Mark \$\{ findingsToGo \} more to post` : 'Post review'/);
  // Post confirms (a dialog on a desktop, the verdict sheet on a phone), posts once, and says it is done.
  assert.match(logic, /if \(!verdict && !await ask\(\{\n\s+title: `Post \$\{/);
  assert.match(logic, /if \(postingFindings\.value\) \{\n\s+return;\n\s+\}/);
  assert.match(logic, /emit\('done', `Review posted on #\$\{ number\.value \}/);
});

test('check 10: a tab shows a count only when it asks for something', () => {
  assert.match(sheet, /count: toGo \? `\$\{ toGo \} to go` : \(openComments\.value\.length \? '✓' : ''\)/);
  assert.match(sheet, /\{ id: 'comments', label: 'Comments', count: fresh \? `\$\{ fresh \} new` : '' \}/);
  assert.match(sheet, /\{ id: 'code', label: 'Code', count: since\?\.shas\?\.length \? `\$\{ since\.shas\.length \} new` : '' \}/);
  assert.match(sheet, /id: 'ci', label: 'CI', count: ci\.failing \? `\$\{ ci\.failing \} failing` : ''/);
});

test('the header\'s ⋯ has what it needs from the view: details, the description, the agent', () => {
  assert.match(logic, /defineExpose\(\{ openDetails, openDescription, showAgent \}\);/);
  assert.match(pr, /v-if="detailsOpen"\n\s+title="Pull request details"[\s\S]{0,120}<UiFacts :rows="prFacts" \/>/);
});

test('the sheet\'s panels are labelled by tabs that exist', () => {
  assert.match(pr, /function panelLabel\(view: string\): string \{\n\s+return findingsLayout\.value \? `pr-sheet-tab-\$\{ sheetTab\.value \}` : `pr-view-tab-\$\{ view \}`;/);
  assert.match(pr, /id-prefix="pr-sheet"/);
  for (const name of ['conversation', 'commits', 'checks', 'files']) {
    assert.match(pr, new RegExp(`:id="panelId\\('${ name }'\\)"\\n\\s+role="tabpanel"\\n\\s+:aria-labelledby="panelLabel\\('${ name }'\\)"`));
  }
});

test('no <script setup> top-level name is declared twice in the PR view or the index (an import shadowed by a ref broke the modal, 2026-11-27)', () => {
  for (const file of ['../components/WorkspacePr.vue', '../components/pr/PrIndex.vue', '../components/pr/LocalComment.vue']) {
    const text = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
    const setup = text.slice(text.indexOf('<script setup'), text.indexOf('</script>'));
    const names = [];

    for (const m of setup.matchAll(/^import\s+(?:type\s+)?\{([^}]*)\}\s+from/gm)) {
      if (/^import\s+type/.test(m[0])) {
        continue;
      }
      for (const part of m[1].split(',').map((p) => p.trim()).filter(Boolean)) {
        if (!part.startsWith('type ')) {
          names.push(part.split(/\s+as\s+/).pop().trim());
        }
      }
    }
    for (const m of setup.matchAll(/^import\s+([A-Za-z_$][\w$]*)\s+from/gm)) {
      names.push(m[1]);
    }
    for (const m of setup.matchAll(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[=:]/gm)) {
      names.push(m[1]);
    }
    for (const m of setup.matchAll(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm)) {
      names.push(m[1]);
    }
    const twice = names.filter((n, i) => names.indexOf(n) !== i);

    assert.deepEqual([...new Set(twice)], [], `${ file } declares these twice`);
  }
});
