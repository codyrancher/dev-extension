<script setup lang="ts">
// Review: what the agent has changed, before it is anybody's pull request.
//
// The PR tab is GitHub's view of a branch somebody pushed. This is the view before that: every
// change on the branch the agent is working on, committed or not, read straight out of the
// checkout the agent works in and drawn the way the PR tab draws a diff. Comments here are not
// kept anywhere - they are the next thing said to the agent. Write a few against the lines they
// are about, press send, and they go into a conversation in this workspace as one prompt: fix
// these, or answer these. The agent's reply is the pane docked above the diff.
import {
  computed, onBeforeUnmount, onMounted, reactive, ref, watch
} from 'vue';
import LabeledSelect from '@shell/components/form/LabeledSelect';
import StudioTerminal from './StudioTerminal.vue';
import { vGrow } from './pr/grow';
import PrButton from './pr/PrButton.vue';
import PrBadge from './pr/PrBadge.vue';
import {
  Box, Card, Row, Spacer, SplitLayout, Stack, UiBanner, UiIcon, UiText, UiTextarea,
} from '../ui';
import {
  parseHunks, highlightRows, hl
} from './pr/diff';
import type { DiffRow } from './pr/diff';
import CodeView from './code/CodeView.vue';
import { fromDiffRows } from './code/rows';
import type { CodeRow } from './code/rows';
import { listConversations, paneCommand } from '../conversations';
import type { ConversationOrigin } from '../agent';
import type { ProjectConversation } from '../conversations';
import { readInWorkspace } from '../workspace-tools';
import { parseWorkspaceDiff } from '../workspace-diff.mjs';
import { requestWorkspace } from '../workspace-service';
import { everyWhileShown } from '../read-pacing.mjs';
import { workspaceRepo } from '../workspace-status';
import { workspaceWorkdir } from '../config/constants';
import { DEFAULT_REPO } from '../reviews';
import { useStore } from 'vuex';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const props = defineProps<{ workspace: Json }>();
const store = useStore();

const REFRESH_MS = 15000;

interface ChangedFile {
  path: string;
  status: 'added' | 'removed' | 'modified' | 'renamed';
  additions: number;
  deletions: number;
  patch: string;
  binary: boolean;
}

const repo = ref(DEFAULT_REPO);
const branch = ref('');
const base = ref('');
const files = ref<ChangedFile[]>([]);
const loading = ref(true);
const error = ref('');
const missing = ref('');
// The branch's commits (newest first), and what the diff is taken between. Empty selections mean
// the defaults: base = where the branch left master, head = the working tree (all changes,
// committed or not). Picking a commit narrows it. `defaultBase` is the merge-base shown as the
// "master" option.
const commits = ref<{ sha: string; subject: string }[]>([]);
const defaultBase = ref('');
const selectedBase = ref('');
const selectedHead = ref('');
const SHA_RE = /^[0-9a-f]{7,40}$/;
let stopBeat: (() => void) | null = null;

async function resolveRepo() {
  repo.value = await workspaceRepo(store, props.workspace);
}

/** Where the agents work: the workspace's own checkout, which is where its dev server runs from too. */
const dir = computed(() => workspaceWorkdir(props.workspace.name));

/**
 * The changes, read out of the clone: the branch against where it left the default branch,
 * plus whatever is not committed, plus files git does not know about yet.
 */
async function readChanges() {
  // Only ever hex commit ids from the list below reach the shell; anything else falls back to the
  // default (merge-base for the base, the working tree for the head).
  const baseSel = SHA_RE.test(selectedBase.value) ? selectedBase.value : '';
  const headSel = SHA_RE.test(selectedHead.value) ? selectedHead.value : '';
  // Head unset means the working tree: the committed diff plus what is staged, unstaged and
  // untracked. A chosen head is a plain commit-to-commit diff, so the untracked sweep is dropped.
  const diffCmd = headSel
    ? `git -c core.quotepath=off diff --no-color --no-ext-diff "$base" ${ headSel } 2>/dev/null`
    : 'git -c core.quotepath=off diff --no-color --no-ext-diff "$base" 2>/dev/null; for f in $(git ls-files --others --exclude-standard | head -40); do git -c core.quotepath=off diff --no-color --no-index /dev/null "$f" 2>/dev/null; done';
  const script = [
    `cd ${ dir.value } 2>/dev/null || { echo "@@NOREPO"; exit 0; }`,
    // upstream is rancher/dashboard once workspace-tools has set the remotes; before that it is
    // origin, and a checkout with neither is diffed against itself.
    'default_base=$(git merge-base upstream/master HEAD 2>/dev/null || git merge-base origin/master HEAD 2>/dev/null || git merge-base origin/HEAD HEAD 2>/dev/null || git rev-parse HEAD)',
    `base=${ baseSel || '$default_base' }`,
    'echo "@@BRANCH $(git rev-parse --abbrev-ref HEAD 2>/dev/null)"',
    'echo "@@DEFAULTBASE $default_base"',
    'echo "@@BASE $base"',
    // The branch's own commits, newest first, for the base/compare pickers.
    'echo "@@COMMITS"',
    'git log --format="%H%x09%s" "$default_base"..HEAD 2>/dev/null | head -100',
    'echo "@@ENDCOMMITS"',
    diffCmd,
    'echo "@@END"',
  ].join('; ');
  let out = '';

  try {
    out = await readInWorkspace(props.workspace.name, script);
  } catch (e: Json) {
    missing.value = e?.message || String(e);

    return;
  }

  if (out.includes('@@NOREPO')) {
    missing.value = `There is no checkout of ${ repo.value } in the workspace yet - it is cloned when the workspace starts.`;
    files.value = [];

    return;
  }
  missing.value = '';
  branch.value = /@@BRANCH (.*)/.exec(out)?.[1]?.trim() || '';
  defaultBase.value = /@@DEFAULTBASE (.*)/.exec(out)?.[1]?.trim() || '';
  base.value = /@@BASE (.*)/.exec(out)?.[1]?.trim() || '';

  const commitBlock = out.slice(out.indexOf('@@COMMITS') + '@@COMMITS'.length, out.indexOf('@@ENDCOMMITS'));

  commits.value = commitBlock.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [sha, ...rest] = line.split('\t');

      return { sha, subject: rest.join('\t') };
    })
    .filter((commit) => SHA_RE.test(commit.sha));

  const diffStart = out.indexOf('@@ENDCOMMITS') + '@@ENDCOMMITS'.length;
  const diffEnd = out.indexOf('@@END', diffStart);

  // One way of splitting a checkout's diff into files, shared with the drawer's Live tab (workspace-diff.mjs).
  files.value = parseWorkspaceDiff(out.slice(diffStart, diffEnd >= 0 ? diffEnd : undefined)) as ChangedFile[];
}

interface RowView { row: DiffRow }
interface FileView { file: ChangedFile; rows: RowView[]; code: CodeRow[] }

/**
 * Each file's diff, twice: as this tab's own rows, and as the shared view's.
 *
 * `code` is what is drawn (see components/code/CodeView.vue, which every diff in this extension
 * now goes through) and each of its rows carries the `DiffRow` it came from in `meta`, so a click
 * still arrives at `lineClick` with the row it has always taken.
 */
const fileViews = computed<FileView[]>(() => files.value.map((file) => {
  const rows: DiffRow[] = parseHunks(file.patch).flatMap((h) => h.rows);

  highlightRows(file.path, rows);

  // Highlighted into `hl()`'s map above, so the html is pulled from there rather than computed
  // a second time.
  const code: CodeRow[] = fromDiffRows(rows).map((row, n) => ({
    ...row,
    html: rows[n].type === 'hunk' ? undefined : hl(rows[n]),
  }));

  return { file, rows: rows.map((row) => ({ row })), code };
}));

const totals = computed(() => ({
  additions: files.value.reduce((t, f) => t + f.additions, 0),
  deletions: files.value.reduce((t, f) => t + f.deletions, 0),
}));

const collapsed = reactive(new Set<string>());
const fileEls = new Map<string, HTMLElement>();

function setFileEl(path: string, el: unknown) {
  if (el instanceof HTMLElement) {
    fileEls.set(path, el);
  } else {
    fileEls.delete(path);
  }
}

function scrollToFile(path: string) {
  collapsed.delete(path);
  requestAnimationFrame(() => fileEls.get(path)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}

// ── Notes: click a line, say something about it ──
const composer = ref<{ path: string; side: 'LEFT' | 'RIGHT'; line: number; code: string } | null>(null);
const composerDraft = ref('');

function lineClick(path: string, row: DiffRow) {
  const side: 'LEFT' | 'RIGHT' | null = row.newN != null ? 'RIGHT' : row.oldN != null ? 'LEFT' : null;

  if (!side) {
    return;
  }
  const line = (side === 'RIGHT' ? row.newN : row.oldN)!;

  if (composer.value && composer.value.path === path && composer.value.line === line && composer.value.side === side) {
    composer.value = null;

    return;
  }
  composer.value = {
    path, side, line, code: row.text,
  };
  composerDraft.value = '';
}

function composerMatches(path: string, row: DiffRow): boolean {
  const c = composer.value;

  return !!c && c.path === path && (c.side === 'RIGHT' ? row.newN === c.line : row.oldN === c.line);
}

// A question, or a remark about the whole change, with no line to hang it on.
const general = ref('');

// ── Sending it to the agent ──
// One comment, one send. Each line's dialog (and the whole-change box) carries its own conversation
// picker and Send: the person writes the comment against the code, chooses a new or existing
// conversation right there, and it goes as one prompt. There is no basket of unsent notes and no
// separate send button at the top - a comment is the next thing said to the agent, said when it is
// written.
const conversations = ref<ProjectConversation[]>([]);
const target = ref('new');
const session = ref('');
const sending = ref(false);
const showPane = ref(false);

async function loadConversations() {
  conversations.value = await listConversations(props.workspace.name).catch(() => []);
}

/** The standing instruction that frames whatever one comment says. */
function intro(): string {
  return `Review feedback on your changes on branch ${ branch.value || '(current)' } in ${ dir.value }, from the person reviewing them in the Rancher dashboard. Address it: make the change if it asks for one, answer it here if it is a question, and say what you did. Do not open a pull request unless asked.`;
}

/**
 * Send one message to the chosen conversation (a new one, or an existing one), and show its pane.
 *
 * `from` is where the comment was written - a file and a line, or the whole-change box - and it
 * goes into the new conversation's id, so "Review feedback" is no longer five conversations with
 * one name between them. See conversation-id.mjs.
 */
async function sendText(text: string, from: ConversationOrigin = ''): Promise<boolean> {
  if (sending.value) {
    return false;
  }
  sending.value = true;
  error.value = '';
  try {
    if (target.value === 'new') {
      // A conversation of its own, said to by dev-api: the workspace prepared and the pane started
      // there, whether or not this page is still open when it gets that far.
      const answer = await requestWorkspace({
        name:    props.workspace.name,
        create:  false,
        message: {
          title: 'Review feedback', prompt: text, from, find: 'none',
        },
      });

      session.value = answer.conversation?.id || '';
      // Keep sending to the conversation just made, so a second comment joins the first.
      target.value = session.value;
      await loadConversations();
    } else {
      const conversation = conversations.value.find((c) => c.id === target.value);

      if (!conversation) {
        throw new Error('That conversation is gone. Pick another, or a new one.');
      }
      // Typed in if it is running, resumed with it if it stopped.
      await requestWorkspace({ name: props.workspace.name, create: false, message: { conversation: conversation.id, prompt: text } });
      session.value = conversation.id;
    }
    showPane.value = true;
    store.dispatch('growl/success', { title: '', message: 'Sent to the agent. Its reply is the pane above the diff.', timeout: 4000 }, { root: true });

    return true;
  } catch (e: Json) {
    error.value = e?.message || String(e);

    return false;
  } finally {
    sending.value = false;
  }
}

/** Send the comment written against a line, then close its dialog. */
async function sendComposer() {
  const c = composer.value;
  const body = composerDraft.value.trim();

  if (!c || !body) {
    return;
  }
  const text = `${ intro() }\n\n${ c.path }:${ c.line }${ c.side === 'LEFT' ? ' (the removed line)' : '' } - on \`${ c.code.trim().slice(0, 160) }\`:\n${ body }`;

  if (await sendText(text, { path: c.path, line: c.line })) {
    composer.value = null;
    composerDraft.value = '';
  }
}

/** Send the whole-change note. */
async function sendGeneral() {
  const body = general.value.trim();

  if (!body) {
    return;
  }
  // The whole-change box is a place too, and a different one from any line in the diff.
  if (await sendText(`${ intro() }\n\n${ body }`, 'review-whole-change')) {
    general.value = '';
  }
}

function fileTone(f: ChangedFile): string {
  return f.status === 'added' ? 'success' : f.status === 'removed' ? 'error' : 'neutral';
}

async function refresh() {
  try {
    await readChanges();
    error.value = '';
  } catch (e: Json) {
    error.value = e?.message || String(e);
  } finally {
    loading.value = false;
  }
}

function shortSha(sha: string): string {
  return (sha || '').slice(0, 7);
}

const baseOptions = computed(() => [
  { label: 'master (branch start)', value: '' },
  ...commits.value.map((c) => ({ label: `${ shortSha(c.sha) } · ${ c.subject }`, value: c.sha })),
]);

const headOptions = computed(() => [
  { label: 'working tree (all changes)', value: '' },
  ...commits.value.map((c) => ({ label: `${ shortSha(c.sha) } · ${ c.subject }`, value: c.sha })),
]);

const targetOptions = computed(() => [
  { label: 'A new conversation', value: 'new' },
  ...conversations.value.map((c) => ({ label: c.title, value: c.id })),
]);

// Re-read the diff the moment the base or compare point changes, rather than waiting for the poll.
watch([selectedBase, selectedHead], () => {
  loading.value = true;
  refresh();
});

onMounted(async() => {
  await resolveRepo();
  await Promise.all([refresh(), loadConversations()]);
  stopBeat = everyWhileShown(() => refresh(), REFRESH_MS);
});

onBeforeUnmount(() => {
  stopBeat?.();
});

defineExpose({ refresh });
</script>

<template>
  <Stack
    gap="3"
    fill
  >
    <Box
      pad="3"
      bordered
      tone="raised"
      radius="card"
    >
      <Stack gap="2">
        <Row
          gap="3"
          align="center"
          wrap
        >
          <Row
            gap="2"
            align="center"
            wrap
          >
            <PrBadge :tone="files.length ? 'accent' : 'neutral'">
              {{ branch || 'no branch' }}
            </PrBadge>
            <UiText weight="semibold">
              {{ repo }}
            </UiText>
            <UiText
              v-if="files.length"
              size="sm"
              tone="muted"
            >
              {{ files.length }} file{{ files.length === 1 ? '' : 's' }} changed ·
              <UiText
                size="sm"
                tone="done"
              >+{{ totals.additions }}</UiText>
              <UiText
                size="sm"
                tone="error"
              > −{{ totals.deletions }}</UiText>
            </UiText>
          </Row>
          <Spacer />
          <Row gap="2">
            <PrButton
              v-if="session"
              size="sm"
              :variant="showPane ? 'accent' : 'default'"
              @click="showPane = !showPane"
            >
              {{ showPane ? 'Hide agent' : 'Show agent' }}
            </PrButton>
            <PrButton
              size="sm"
              @click="refresh"
            >
              Refresh
            </PrButton>
          </Row>
        </Row>
        <Row
          gap="2"
          align="center"
          wrap
        >
          <UiText
            size="sm"
            tone="muted"
          >
            Diff
          </UiText>
          <LabeledSelect
            :value="selectedBase"
            :options="baseOptions"
            label="From"
            @update:value="(v: string) => (selectedBase = v)"
          />
          <UiText
            size="sm"
            tone="muted"
          >
            →
          </UiText>
          <LabeledSelect
            :value="selectedHead"
            :options="headOptions"
            label="Compare"
            @update:value="(v: string) => (selectedHead = v)"
          />
          <UiText
            size="sm"
            tone="muted"
          >
            Read from the agent's checkout in {{ dir }}. Comments are not kept: they are the next thing said to the agent.
          </UiText>
        </Row>
      </Stack>
    </Box>

    <Box
      v-if="showPane && session"
      bordered
      radius="card"
      tone="surface"
    >
      <Stack gap="0">
        <Box
          pad="2"
          tone="raised"
        >
          <Row
            gap="2"
            align="center"
          >
            <UiText weight="semibold">
              Agent
            </UiText>
            <UiText
              size="sm"
              tone="muted"
            >
              conversation {{ session }} in {{ workspace.name }}
            </UiText>
            <Spacer />
            <PrButton
              variant="ghost"
              size="mini"
              @click="showPane = false"
            >
              &times;
            </PrButton>
          </Row>
        </Box>
        <StudioTerminal
          :key="session"
          :session="session"
          :command="paneCommand(workspace.name, session)"
        />
      </Stack>
    </Box>

    <UiBanner
      v-if="error"
      color="error"
      :label="error"
    />
    <UiBanner
      v-else-if="missing"
      color="info"
      :label="missing"
    />
    <Box
      v-else-if="loading"
      pad="4"
    >
      <UiText tone="muted">
        Reading the checkout…
      </UiText>
    </Box>
    <Box
      v-else-if="!files.length"
      pad="4"
    >
      <UiText tone="muted">
        Nothing has changed on {{ branch || 'this branch' }} yet.
      </UiText>
    </Box>

    <SplitLayout
      v-if="files.length"
      side-width="260px"
      gap="4"
      fill
    >
      <template #side>
        <Box
          scroll="y"
          fill
        >
          <Stack gap="1">
            <Card
              v-for="fv in fileViews"
              :key="fv.file.path"
              as="button"
              type="button"
              row
              interactive
              :title="fv.file.path"
              @click="scrollToFile(fv.file.path)"
            >
              <UiText
                size="sm"
                truncate
              >
                {{ fv.file.path }}
              </UiText>
              <Spacer />
              <Row gap="1">
                <UiText
                  size="xs"
                  tone="done"
                >
                  +{{ fv.file.additions }}
                </UiText>
                <UiText
                  size="xs"
                  tone="error"
                >
                  −{{ fv.file.deletions }}
                </UiText>
              </Row>
            </Card>
          </Stack>
        </Box>
      </template>

      <Box
        scroll="y"
        fill
      >
        <Stack gap="4">
          <!-- A question, or a remark about the whole change. -->
          <Box
            pad="3"
            bordered
            tone="raised"
            radius="card"
          >
            <Stack gap="2">
              <Row
                gap="2"
                align="center"
              >
                <PrBadge tone="accent">
                  To the agent
                </PrBadge>
                <UiText
                  size="sm"
                  tone="muted"
                >
                  A question about the change, or a note that is not about one line.
                </UiText>
              </Row>
              <UiTextarea
                v-model="general"
                v-grow
                :rows="2"
                placeholder="Why did you change the validator this way? / Please also cover the IPv6 zone-id case."
                @keydown.enter.ctrl.prevent="sendGeneral"
              />
              <Row
                gap="2"
                align="center"
                wrap
              >
                <LabeledSelect
                  :value="target"
                  :options="targetOptions"
                  label="Conversation"
                  @update:value="(v: string) => (target = v)"
                />
                <PrButton
                  size="sm"
                  variant="primary"
                  :disabled="!general.trim() || sending"
                  @click="sendGeneral"
                >
                  {{ sending ? 'Sending…' : 'Send to the agent' }}
                </PrButton>
              </Row>
            </Stack>
          </Box>

          <Box
            v-for="fv in fileViews"
            :key="fv.file.path"
            :ref="(el: unknown) => setFileEl(fv.file.path, (el as any)?.$el || el)"
            bordered
            radius="card"
          >
            <Stack gap="0">
              <Card
                as="button"
                type="button"
                row
                interactive
                @click="collapsed.has(fv.file.path) ? collapsed.delete(fv.file.path) : collapsed.add(fv.file.path)"
              >
                <UiIcon
                  :name="collapsed.has(fv.file.path) ? 'icon-chevron-right' : 'icon-chevron-down'"
                  size="xs"
                  tone="muted"
                />
                <UiText
                  size="sm"
                  weight="semibold"
                  mono
                  truncate
                >
                  {{ fv.file.path }}
                </UiText>
                <Spacer />
                <Row
                  gap="2"
                  align="center"
                >
                  <PrBadge :tone="fileTone(fv.file)">
                    {{ fv.file.status }}
                  </PrBadge>
                  <UiText
                    size="xs"
                    tone="done"
                  >
                    +{{ fv.file.additions }}
                  </UiText>
                  <UiText
                    size="xs"
                    tone="error"
                  >
                    −{{ fv.file.deletions }}
                  </UiText>
                </Row>
              </Card>
              <CodeView
                v-if="fv.file.patch && !collapsed.has(fv.file.path)"
                :rows="fv.code"
                selectable
                @pick="(range) => lineClick(fv.file.path, fv.code[range[0]].meta as DiffRow)"
              >
                <!-- The composer, under the line it is about: what the table's `comment-row` was. -->
                <template #after="{ row }">
                  <Box
                    v-if="composerMatches(fv.file.path, row.meta as DiffRow)"
                    pad="3"
                  >
                    <Box
                      pad="3"
                      bordered
                      tone="raised"
                      radius="card"
                    >
                      <Stack gap="2">
                        <UiText
                          size="sm"
                          weight="semibold"
                        >
                          To the agent — L{{ composer!.line }}
                        </UiText>
                        <UiTextarea
                          v-model="composerDraft"
                          v-grow
                          placeholder="What should change here, or what do you want to know about it?"
                          @keydown.esc.prevent="composer = null"
                          @keydown.enter.ctrl.prevent="sendComposer"
                        />
                        <Row
                          gap="2"
                          align="center"
                          wrap
                        >
                          <LabeledSelect
                            :value="target"
                            :options="targetOptions"
                            label="Conversation"
                            @update:value="(v: string) => (target = v)"
                          />
                          <PrButton
                            size="mini"
                            variant="primary"
                            :disabled="!composerDraft.trim() || sending"
                            @click="sendComposer"
                          >
                            {{ sending ? 'Sending…' : 'Send to the agent' }}
                          </PrButton>
                          <PrButton
                            size="mini"
                            @click="composer = null"
                          >
                            Cancel
                          </PrButton>
                        </Row>
                      </Stack>
                    </Box>
                  </Box>
                </template>
              </CodeView>
              <Box
                v-else-if="!collapsed.has(fv.file.path)"
                pad="3"
              >
                <UiText
                  size="sm"
                  tone="muted"
                >
                  {{ fv.file.binary ? 'Binary file.' : 'No diff to show.' }}
                </UiText>
              </Box>
            </Stack>
          </Box>
        </Stack>
      </Box>
    </SplitLayout>
  </Stack>
</template>
