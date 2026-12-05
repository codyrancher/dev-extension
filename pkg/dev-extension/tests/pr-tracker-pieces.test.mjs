// The pieces the pull request view's tracker and people line are built from (pr-modal design §4.3, §5.2 to §5.6,
// §11.1): the library's new props, FindingsSection's heading and host mode, ThreadCard's drafted-reply actions and
// gone drafts, and Reviewers.vue's strip with its re-request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const reviewers = read('components/pr/Reviewers.vue');
const section = read('components/review/FindingsSection.vue');
const card = read('components/pr/ThreadCard.vue');

// Reviewers.vue's pure function, lifted out of the component's script as written.
const stripSource = reviewers.slice(reviewers.indexOf('function reviewerStrip('), reviewers.indexOf('\n}\n', reviewers.indexOf('function reviewerStrip(')) + 2);
// eslint-disable-next-line no-new-func
const reviewerStrip = new Function(`${ stripSource }\nreturn reviewerStrip;`)();

test('Box: scrollPadTop is the scroller\'s scroll-padding-top, a length or px', () => {
  const box = read('ui/layout/Box.vue');

  assert.match(box, /scrollPadTop: \{\n\s+type: {4}\[String, Number\],\n\s+default: '',/);
  assert.match(box, /style\.scrollPaddingTop = typeof this\.scrollPadTop === 'number' \? `\$\{ this\.scrollPadTop \}px` : this\.scrollPadTop;/);
  assert.ok(JSON.parse(read('ui/catalog.json')).layout.Box.props.includes('scrollPadTop'));
});

test('UiRichText: a clamp clips with a 24px fade, a link under it says so, and focus in the hidden part opens it', () => {
  const rich = read('ui/base/UiRichText.vue');

  assert.match(rich, /clamp: \{\n\s+type: {4}String,\n\s+default: '',/);
  assert.match(rich, /clampLabel: \{\n\s+type: {4}String,\n\s+default: 'Show the whole description',/);
  assert.match(rich, /&--clamped \{\n\s+overflow: {3}hidden;\n\s+mask-image: linear-gradient\(to bottom, currentColor calc\(100% - 24px\), transparent 100%\);/);
  assert.match(rich, /<UiButton\n\s+v-if="overflows"\n\s+variant="link"\n\s+size="small"\n\s+flush\n\s+:aria-expanded="open \? 'true' : 'false'"\n\s+:aria-controls="clampId"/);
  assert.match(rich, /\{\{ open \? 'Show less' : clampLabel \}\}/);
  // Only text that is taller than the clamp gets the link; an image loading or a narrower window measures again.
  assert.match(rich, /this\.overflows = el\.scrollHeight > el\.clientHeight \+ 1;/);
  assert.match(rich, /new ResizeObserver\(\(\) => this\.measure\(\)\)/);
  assert.match(rich, /@focusin="onFocusIn"/);
  assert.match(rich, /if \(at && box && at\.bottom > box\.bottom - CLAMP_FADE\) \{\n\s+this\.open = true;/);
  assert.match(rich, /const CLAMP_FADE = 24;/);
  // Off (''), it is the element it always was.
  assert.match(rich, /<component\n\s+:is="inline \? 'span' : 'div'"\n\s+v-else\n\s+ref="body"\n\s+class="ui-rich"\n\s+:class="classes"/);
  assert.ok(JSON.parse(read('ui/catalog.json')).base.UiRichText.props.includes('clamp'));
});

test('UiPager: a box whose discussion asks the person carries the asking dot over the fresh one, and says so', () => {
  const pager = read('ui/base/UiPager.vue');

  assert.match(pager, /'ui-pager__marker--asking': !!item\.asking,/);
  assert.match(pager, /const asks = item\.asking \? ', the agent asks you something' : '';/);
  // The asking rule comes after the shared dot, so its color wins when both are set.
  const dot = pager.indexOf('&--fresh::after,\n    &--asking::after {');
  const asking = pager.indexOf('&--asking::after {\n      background: var(--status-asking);');

  assert.ok(dot > 0 && asking > dot, 'asking\'s color after the shared dot');
  assert.match(pager, /width: {9}6px;\n\s+height: {8}6px;/);
  assert.doesNotMatch(pager, /picker|UiMenu|UiActionSheet/, 'boxes, no picker');
});

test('StickyBar: tone="raised" paints a raised box\'s ground, after the other grounds', () => {
  const sticky = read('ui/layout/StickyBar.vue');

  assert.match(sticky, /tone: \{\n\s+type: {6}String,\n\s+default: {3}'',\n\s+validator: \(v\) => \['', 'raised'\]\.includes\(v\),/);
  assert.match(sticky, /'sticky-bar--raised': tone === 'raised'/);
  assert.ok(sticky.indexOf('.sticky-bar--raised {\n  background: var(--dev-card-bg);') > sticky.indexOf('.sticky-bar--controls {'));
});

test('UiTabBar: a count takes countTone (or tone), accent among them, and may be words', () => {
  const bar = read('ui/base/UiTabBar.vue');

  assert.match(bar, /const tone = tab\.countTone \|\| tab\.tone \|\| '';\n\n\s+return tone && tone !== 'default' \? `ui-tab-bar__count--\$\{ tone \}` : '';/);
  assert.match(bar, /&--accent {4}\{ --ui-tab-bar-tint: var\(--dev-accent\); \}/);
  assert.match(bar, /&--done,\n\s+&--accent \{\n\s+background: color-mix\(in srgb, var\(--ui-tab-bar-tint\) var\(--dev-badge-fill\), var\(--body-bg\)\);/);
  assert.match(bar, /v-if="tab\.count !== undefined && tab\.count !== null && tab\.count !== ''"/, 'a count of 0 or words still shows');
});

test('FindingsSection: a heading leads the position row, drawn even for one item, on the raised ground and padded 10', () => {
  assert.match(section, /heading: \{\n\s+type: {4}String,\n\s+default: '',/);
  // The count line rather than the tally: with every finding skipped there is no count, and no row for it.
  assert.match(section, /positioned\(\) \{\n\s+return !!this\.heading \|\| this\.paged;/);
  assert.match(section, /<StickyBar\n\s+v-if="positioned[^\n]*"\n\s+controls\n\s+:tone="heading \? 'raised' : ''"\n\s+data-testid="findings-position"\n\s+v-bind="positionAttrs"/);
  assert.match(section, /:pad-inline="heading \? 4 : null"/);
  // Heading, then 20 (gap 5) to the boxes; on a phone the heading's line takes a row of its own.
  assert.match(section, /:gap="heading && !narrow \? 5 : 4"/);
  assert.match(section, /:min-width="narrow \? '100%' : ''"/);
  const head = section.slice(section.indexOf('data-testid="findings-heading"'), section.indexOf('<UiPager'));

  assert.match(head, /size="md"\n\s+weight="semibold"/, '13/18 semibold');
  // No "n marked good · n to go" anywhere by the pager (the person, 2026-12-01): its boxes say which are done.
  assert.doesNotMatch(section, /findings-count|countLine/);
});

test('FindingsSection: decision="host" draws no footer, listens only on itself, and exposes its decisions', () => {
  assert.match(section, /decision: \{\n\s+type: {6}String,\n\s+default: {3}'footer',\n\s+validator: \(v\) => \['footer', 'host'\]\.includes\(v\),/);
  assert.match(section, /<template v-if="!host">\n\s+<UiModalHead :footer="footerShown \|\| linksInFoot">/);
  assert.match(section, /if \(!this\.host\) \{\n\s+this\.onKeys = \(event\) => this\.keys\(event\);\n\s+document\.addEventListener\('keydown', this\.onKeys\);/);
  assert.match(section, /@keydown="onOwnKeys"/);
  assert.match(section, /onOwnKeys\(event\) \{\n\s+if \(this\.host\) \{\n\s+this\.keys\(event, true\);/);
  assert.match(section, /if \(!own && \(!sheet \|\| !\(sheet\.contains\(t\) \|\| t === document\.body\)\)\) \{/);
  // The four the header calls through a ref, by these names.
  assert.match(section, /next\(\) \{\n\s+return this\.toNextToGo\(\) !== false;/);
  // The walk's own, for the pull request view's Conversation tab (2026-12-05): its boxes, J and K, and "Go through".
  assert.match(section, /goBox\(i, said = ''\) \{/);
  assert.match(section, /step\(by = 1\) \{\n\s+return this\.goBox\(stepBox\(this\.boxes\.length, this\.walkAt, by\)\);/);
  assert.match(section, /toGo\(\) \{\n\s+const box = this\.boxes\[this\.walkAt\]\?\.state === 'todo' \? this\.walkAt : nextToGoBox\(this\.boxes, this\.walkAt\);/);
  assert.match(section, /land\(key, said = ''\) \{/);
  assert.match(section, /this\.confirmPost\(post \? post\[1\] : FINDING_VERDICTS\.some\(\(v\) => v\.id === id\) \? id : this\.verdictNow\);/);
  assert.match(section, /async send\(how = 'send'\) \{/);
  // The question's words are review-post.mjs replySendQuestion's (tests/reply-comments.test.mjs).
  assert.match(section, /const question = replySendQuestion\(how, t\.all, this\.prNumber\);/);
  assert.match(section, /if \(!await this\.askQuestion\(question\)\) \{\n\s+return;\n\s+\}\n\s+await this\.sendReplies\(how\);/);
  assert.match(section, /async markAll\(\) \{/);
  assert.match(section, /c\.status = 'approved';\n\s+if \(await this\.change\(c, \(\) => updateComment\(this\.prNumber, c\.id, \{ status: 'approved' \}, this\.repo\)\) === false\) \{/, 'one write each, the press\'s path');
  assert.match(section, /this\.undo = \{ list: marked, at: this\.at \};/);
  assert.match(section, /`Marked \$\{ u\.list\.length \} good`/);
  // The counts, emitted as they change, for a host that draws its own face.
  assert.match(section, /tallyKey: \{\n\s+immediate: true,\n\s+handler\(\) \{\n\s+this\.\$emit\('tally', this\.tally\);/);
  assert.match(section, /emits: \[[^\]]*'tally'[^\]]*\]/);
});

test('FindingsSection: the host\'s hooks, the code switch, asking markers and gone drafts that count as to go', () => {
  assert.match(section, /positionAttrs: \{\n\s+type: {4}Object,\n\s+default: \(\) => \(\{\}\),/);
  assert.match(section, /:code="code"/);
  assert.match(section, /:data-pr-tracker-item="!walk && \(paged \|\| j === at\) \? '' : null"/);
  assert.match(section, /return markersOf\(this\.counted\)\.map\(\(m, i\) => \(\{ \.\.\.m, asking: !!this\.items\[i\]\?\.asking \}\)\);/);
  assert.match(section, /return this\.items\.map\(\(c\) => \(c\.gone \? \{ \.\.\.c, drafts: \(c\.drafts \|\| \[\]\)\.map\(\(d\) => \(\{ \.\.\.d, status: 'pending' \}\)\) \} : c\)\);/);
  assert.match(section, /return this\.isFindings && !this\.walk \? null : repliesTally\(this\.counted\);/, 'the walk has both');
  // A drafted reply marked good in its card moves on as a finding does, with Undo.
  assert.match(section, /@marked="\(draft\) => onDraftMarked\(c, draft\)"/);
  assert.match(section, /this\.undo = \{ draft, at: this\.at \};\n(\s+\/\/[^\n]*\n)*\s+if \(markState\(c\) === 'good' \|\| this\.walk\) \{\n\s+if \(this\.paged \|\| this\.walk\) \{\n\s+this\.toNextToGo\(\);/, 'in the walk each draft is a box of its own');
  assert.match(section, /card\?\.querySelector\?\.\('\[data-testid="dev-draft-good"\]\[aria-pressed="false"\]'\) \|\|\n\s+card\?\.querySelector\?\.\('\[data-testid="dev-draft-discard"\]'\)/);
});

test('the gone-draft rule counts the way the tracker says: to go, so nothing is ready to send', () => {
  const counted = new Function('items', `return ${ section.match(/return (this\.items\.map\(\(c\) => \(c\.gone[^;]+);/)[1].replace('this.items', 'items') };`);
  const items = [{ drafts: [{ status: 'approved' }] }, { gone: true, drafts: [{ status: 'approved' }] }];
  const out = counted(items);

  assert.equal(out[0], items[0], 'an ordinary card is the same object');
  assert.equal(out[1].drafts[0].status, 'pending');
  assert.equal(items[1].drafts[0].status, 'approved', 'the card itself is not changed');
});

test('ThreadCard: a drafted reply has a finding\'s actions, Discard behind ⋯ and asking first', () => {
  const row = card.slice(card.indexOf('data-testid="dev-draft-actions"'), card.indexOf('A gone draft: nothing to mark'));

  assert.match(row, /:variant="t\.rd\.status === 'approved' \? 'success' : 'primary'"\n\s+left-icon="checkmark"\n\s+:aria-pressed="t\.rd\.status === 'approved' \? 'true' : 'false'"\n\s+data-testid="dev-draft-good"/);
  assert.match(row, /v-if="narrow"\n\s+size="large"\n\s+min-width="100%"/, 'the card\'s width at 44 on a phone');
  assert.match(row, /:size="narrow \? 'large' : 'small'"\n\s+variant="secondary"\n\s+:disabled="msgBusy === t\.id"\n\s+data-testid="dev-draft-edit"/);
  assert.match(row, /<DiscussButton\n\s+:size="narrow \? 'large' : 'small'"\n\s+:session="sessions\[msgKey\(t\)\] \|\| ''"\n\s+:open="!!discussing\[msgKey\(t\)\] && !!discussShown\[msgKey\(t\)\]"\n\s+data-testid="dev-draft-discuss"/);
  assert.match(row, /:items="\[\{ id: 'discard', label: 'Discard draft', icon: 'icon-delete', danger: true, testid: 'dev-draft-discard' \}\]"/);
  assert.match(row, /icon="icon-actions"\n\s+:size="narrow \? 'bar' : 'md'"\n\s+tone="default"\n\s+aria-label="More for this draft"/);
  assert.doesNotMatch(row, /variant="danger"/, 'no red Discard in sight');
  assert.match(card, /title: {8}'Discard this drafted reply\?',\n\s+message: {6}'It hasn\\'t been sent\.',/);
  // The mark is told to the host after dev-api took it.
  assert.match(card, /await markReplyDraft\(props\.pr, rd\.id, next, props\.repo\);\n(\s+\/\/[^\n]*\n)*\s+emit\('marked', rd\);/);
});

test('ThreadCard: one badge for what is unsent, the agent\'s mark on what it wrote, nothing "yours"', () => {
  assert.match(card, /\{ label: 'draft · good', tone: 'done' \} : \{ label: 'draft · to go', tone: 'attention' \}/);
  assert.match(card, /\{ label: 'finding · good', tone: 'done' \} : \{ label: 'finding · to go', tone: 'attention' \}/);
  assert.doesNotMatch(card, /draft · not posted|draft · marked good/);
  assert.match(card, /<template v-if="byAgent\(t\)">\n\s+<UiIcon\n\s+name="dev-agent"\n\s+size="md"\n\s+\/>\n\s+<UiText\n\s+size="xs"\n\s+weight="semibold"\n\s+>\n\s+agent\n/);
  assert.match(card, /return String\(t\.rd\.who \|\| t\.who \|\| 'agent'\) !== 'you';/, 'a drafted reply is the agent\'s');
  assert.match(card, /return isFinding\(t\) && String\(t\.who \|\| 'agent'\) !== 'you';/, 'a finding unless the person wrote it');
  // In what it draws, that is: the comments may say the word.
  const drawn = card.slice(card.indexOf('<template>')).replace(/<!--[\s\S]*?-->/g, '');

  assert.doesNotMatch(drawn, /\byours\b/i);
});

test('ThreadCard: a gone draft says why, offers only Discard (asking first), and no place, reply or Mark good', () => {
  assert.match(card, /const gone = computed\(\(\) => c\.value\.gone === true\);/);
  assert.match(card, /<UiBanner\n\s+v-if="gone"\n\s+color="warning"\n\s+label="Answers a comment that's gone: discard it\."/);
  assert.match(card, /v-if="!bare && !gone"/);
  assert.match(card, /const replyable = computed\(\(\) => !c\.value\.local && !c\.value\.review && !!props\.pr && !props\.bare && !gone\.value && props\.threadActions\);/);
  assert.match(card, /v-if="t\.rd && editingMsg !== t\.id && !gone"/);
  assert.match(card, /v-if="t\.rd && editingMsg !== t\.id && gone"[\s\S]{0,200}variant="primary"[\s\S]{0,200}data-testid="dev-draft-discard"\n\s+@click="dropDraft\(t\)"\n\s+>\n\s+Discard draft/);
  assert.match(card, /return t\.rd\.status === 'approved' && !gone\.value \?/, 'always to go');
});

test('reviewerStrip: one state each, the author left out, "you", and who a review can be asked of again', () => {
  const rows = reviewerStrip({
    asked:    ['reviewer-four', 'reviewer-five'],
    approved: ['reviewer-three'],
    reviewed: [
      { who: 'reviewer-two', state: 'DISMISSED' },
      { who: 'reviewer-one', state: 'CHANGES_REQUESTED' },
      { who: 'octocat', state: 'COMMENTED' },
      { who: 'reviewer-five', state: 'COMMENTED' },
      { who: 'author-person', state: 'COMMENTED' },
      { who: 'reviewer-six', state: 'COMMENTED' },
    ],
    author: 'author-person',
    viewer: 'octocat',
  });
  const by = Object.fromEntries(rows.map((r) => [r.who, r]));

  assert.deepEqual(rows.map((r) => r.who), ['reviewer-three', 'reviewer-one', 'reviewer-two', 'octocat', 'reviewer-five', 'reviewer-six', 'reviewer-four'], 'approved, the other verdicts, then asked');
  assert.equal(by['author-person'], undefined, 'the author is left out');
  assert.equal(by['reviewer-three'].state, 'approved');
  assert.equal(by['reviewer-one'].state, 'changes');
  assert.equal(by['reviewer-two'].state, 'dismissed');
  assert.equal(by['reviewer-four'].state, 'awaiting', 'asked, not reviewed: requested');
  assert.equal(by['reviewer-five'].state, 'again', 'reviewed, then asked again');
  assert.equal(by.octocat.you, true);
  assert.deepEqual(rows.filter((r) => r.eligible).map((r) => r.who), ['reviewer-one', 'reviewer-two', 'reviewer-six'], 'changes, dismissed or commented, not asked now, not the viewer');
  assert.equal(by['reviewer-four'].reviewed, false, 'a requested reviewer links to their profile');
});

test('reviewerStrip: the latest verdict wins over approved, and a strip\'s own request reads "asked again" at once', () => {
  const rows = reviewerStrip({ approved: ['a'], reviewed: [{ who: 'a', state: 'DISMISSED' }], again: ['a'] });

  assert.equal(rows[0].verdict, 'dismissed');
  assert.equal(rows[0].state, 'again');
  assert.equal(rows[0].eligible, false);
  assert.deepEqual(reviewerStrip({}), [], 'nobody yet');
  assert.equal(reviewerStrip({ reviewed: [{ who: 'x', state: 'APPROVED' }] })[0].eligible, false, 'an approval is not asked again');
});

test('Reviewers strip: its hooks, one line on a desktop, wrapping 44 rows and a bottom-sheet picker on a phone', () => {
  assert.match(reviewers, /layout: \{\n\s+type: {6}String,\n\s+default: {3}'',\n\s+validator: \(v\) => \['', 'strip'\]\.includes\(v\),/);
  assert.match(reviewers, /:data-testid="strip \? 'pr-reviewers' : null"\n\s+:data-pr-focus="strip \? 'reviewers' : null"/);
  assert.match(reviewers, /emits: \['changed', 'error', 'asked', 'reviews'\],/);
  assert.doesNotMatch(reviewers, /No reviewers assigned yet/);
  assert.match(reviewers, /\n\s+nobody yet\n/);
  // A name opens their reviews; someone asked who has not reviewed links to GitHub.
  assert.match(reviewers, /if \(!row\.reviewed\) \{\n\s+return;\n\s+\}\n\s+event\.preventDefault\(\);\n\s+this\.\$emit\('reviews', row\.who\);/);
  assert.match(reviewers, /\{\{ row\.you \? 'you' : `@\$\{ row\.who \}` \}\}/);
  // GitHub-style reviewer widget: avatar badge, handle, state icon, and re-request refresh icon button.
  for (const [state, words, tone] of [['approved', 'approved', 'done'], ['changes', 'changes requested', 'error'], ['commented', 'commented', 'muted'], ['dismissed', 'dismissed', 'muted'], ['awaiting', 'requested', 'attention'], ['again', 'asked again', 'attention']]) {
    assert.match(reviewers, new RegExp(`${ state }: +\\{\\n\\s+icon: [^\\n]*badge: '${ words }', badgeTone: '${ tone }'`), state);
  }
  assert.match(reviewers, /icon="icon-gear"\n\s+size="md"\n\s+:tone="open \? 'accent' : 'muted'"\n\s+aria-label="Edit reviewers"/);
  assert.match(reviewers, /:icon="busy === row\.who \? 'icon-spinner' : 'icon-refresh'"\n\s+size="sm"\n\s+tone="muted"/);
  assert.match(reviewers, /v-if="eligible\.length > 1"[\s\S]{0,300}Re-request all \(\{\{ eligible\.length \}\}\)/);
  // A phone: the same line wrapping in 44 rows (#19961's three reviewers took 191 px as a row each, now two rows):
  // each reviewer one group, the name a 44 tall link, Edit at the right of the row it lands on.
  const phone = reviewers.slice(reviewers.indexOf('<Row\n        v-else\n'), reviewers.indexOf('</template>', reviewers.indexOf('<Row\n        v-else\n')));

  assert.match(phone, /^<Row\n\s+v-else\n\s+gap="4"\n\s+row-gap="0"\n\s+align="center"\n\s+wrap\n\s+>\n\s+<UiText size="md">\n\s+Reviewers/);
  assert.doesNotMatch(phone, /StickyBar|<Stack/, 'no row per reviewer');
  assert.match(phone, /<Row\n\s+v-for="row in stripRows"\n\s+:key="row\.who"\n\s+gap="2"\n\s+align="center"\n\s+:data-reviewer="row\.who"\n\s+>\n\s+<UiBadge\n\s+size="xs"\n\s+tone="muted"\n\s+>\n\s+\{\{ initial\(row\.who\) \}\}\n\s+<\/UiBadge>\n\s+<UiLink\n\s+:href="`https:\/\/github\.com\/\$\{ row\.who \}`"\n\s+:external="!row\.reviewed"\n\s+touch\n/);
  assert.match(phone, /:icon="busy === row\.who \? 'icon-spinner' : 'icon-refresh'"[\s\S]{0,200}data-testid="pr-reviewer-rerequest"/);
  assert.match(phone, /data-testid="pr-reviewer-state"/);
  assert.match(phone, /data-testid="pr-reviewers-rerequest-all"/);
  assert.match(phone, /<Row\n\s+fill\n\s+justify="end"\n\s+>\n\s+<UiButton\n\s+ref="trigger"\n\s+variant="tertiary"\n\s+size="small"\n\s+left-icon="gear"\n\s+aria-label="Edit reviewers"[\s\S]{0,200}data-testid="pr-reviewers-edit"[\s\S]{0,80}Edit\n\s+<\/UiButton>\n\s+<\/Row>\n\s+<\/Row>\n\s+$/);
  assert.match(reviewers, /:sheet="strip && narrow"/);
  // The link's phone target: 44 tall around its words, in UiLink itself.
  const link = read('ui/base/UiLink.vue');

  assert.match(link, /touch: \{\n\s+type: {4}Boolean,\n\s+default: false,/);
  assert.match(link, /@media \(max-width: 760px\) \{\n\s+\.ui-link--touch \{\n\s+display: {5}inline-flex;\n\s+align-items: center;\n\s+min-height: {2}44px;/);
});

test('Reviewers: a re-request asks first and sends one request; several go through one dialog', () => {
  assert.match(reviewers, /title: {8}`Re-request review from @\$\{ who \}\?`,\n\s+message: {6}`GitHub notifies them and puts #\$\{ this\.pr \} back in their review queue\.`,\n\s+confirmLabel: 'Re-request review',/);
  assert.match(reviewers, /await this\.askAgain\(\[who\]\);/);
  assert.match(reviewers, /const \{ refused \} = await requestReviewers\(this\.repo, this\.pr, logins\);/);
  assert.match(reviewers, /this\.again = \[\.\.\.new Set\(\[\.\.\.this\.again, \.\.\.took\]\)\];\n\s+this\.\$emit\('changed', \[\.\.\.new Set\(\[\.\.\.this\.asked, \.\.\.took\]\)\]\);\n\s+for \(const who of took\) \{\n\s+this\.\$emit\('asked', who\);/);
  // rerequest(): the dialog the face and Re-request all open.
  assert.match(reviewers, /rerequest\(\) \{\n\s+const rows = this\.stripRows\.filter\(\(r\) => r\.eligible\);/);
  assert.match(reviewers, /:title="`Re-request review on #\$\{ pr \}`"/);
  assert.match(reviewers, /<UiCheckbox\n\s+v-for="row in rerequesting\.rows"[\s\S]{0,200}:label="`@\$\{ row\.who \} · \$\{ \$options\.STATES\[row\.verdict\]\.why \}`"/);
  assert.match(reviewers, /why: 'review dismissed'/);
  assert.match(reviewers, /GitHub notifies everyone you pick\./);
  assert.match(reviewers, /return n > 1 \? `Re-request \$\{ n \} reviews` : 'Re-request review';/);
  assert.match(reviewers, /:disabled="!rerequesting\.picked\.length"/);
  assert.match(reviewers, /d\.busy = true;\n\s+await this\.askAgain\(\[\.\.\.d\.picked\]\);/, 'one request with every checked login');
  assert.match(reviewers, /eligible\(\) \{\n\s+return this\.stripRows\.filter\(\(r\) => r\.eligible\)\.map\(\(r\) => r\.who\);/);
});

test('one component under components/ asks GitHub for a reviewer or takes one off', () => {
  const root = new URL('../components/', import.meta.url).pathname;
  const callers = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(vue|ts|mjs)$/.test(entry.name) && /\b(requestReviewers|removeReviewers)\(/.test(fs.readFileSync(full, 'utf8'))) {
        callers.push(path.relative(root, full));
      }
    }
  };

  walk(root);
  assert.deepEqual(callers, ['pr/Reviewers.vue']);
});

test('a re-request of several people goes to GitHub as one request, retried one at a time only when refused', () => {
  const github = fs.readFileSync(new URL('../github.ts', import.meta.url), 'utf8');
  const fn = github.slice(github.indexOf('export async function requestReviewers'), github.indexOf('/** One released Rancher server version'));

  assert.match(fn, /if \(logins\.length > 1\) \{\s*try \{\s*await rest\('POST', `\/repos\/\$\{ repo \}\/pulls\/\$\{ pr \}\/requested_reviewers`, \{ reviewers: logins \}\);/);
  assert.ok(fn.indexOf('{ reviewers: logins }') < fn.indexOf('for (const login of logins)'), 'the one request comes before the per-person retry');
});
