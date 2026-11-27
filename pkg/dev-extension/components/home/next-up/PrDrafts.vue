<script>
// Drafted replies to send, for Next up's sheet (decision-sources.md §2.7, findings.md's frame with drafts in
// place of findings): one draft at a time, with the reviewer's comment it answers (three lines), the six rows
// of code it is on, and the draft exactly as it will post. Mark good is the draft's own primary, Edit and ⋯
// (Discard) sit beside it. Marking, editing and discarding are dev-api's draft writes, each on a press, and
// post nothing to GitHub; sending is the sheet's footer, which confirms naming the PR.
import {
  Box, Row, Spacer, Stack, UiBanner, UiBadge, UiButton, UiDialog, UiIconButton, UiMenu, UiRichText, UiSkeleton, UiText, UiTextarea,
} from '../../../ui';
import { UiCodeLines } from '../../../ui/code';
import AskMixin from '../../ask';
import {
  prDetail, markReplyDraft, updateReplyDraft, discardReplyDraft,
} from '../../../reviews';
import { renderMd } from '../../pr/diff';
import { draftRows } from './next-up-sheets.mjs';

export default {
  name: 'NextUpPrDrafts',

  components: {
    Box, Row, Spacer, Stack, UiBanner, UiBadge, UiButton, UiDialog, UiIconButton, UiMenu, UiRichText, UiSkeleton, UiText, UiTextarea, UiCodeLines,
  },

  mixins: [AskMixin],

  props: {
    repo: {
      type:     String,
      required: true,
    },
    number: {
      type:     Number,
      required: true,
    },
  },

  /** `drafts`: the drafts as they stand now, for the footer's label and its send. */
  emits: ['drafts'],

  data() {
    return {
      rows: [], at: 0, loading: true, error: '', editing: false, text: '', busy: '', note: '', undo: null,
    };
  },

  computed: {
    current() {
      return this.rows[this.at] || null;
    },

    marked() {
      return this.rows.filter((r) => r.status === 'approved').length;
    },

    status() {
      return `Reply ${ this.at + 1 } of ${ this.rows.length } · ${ this.marked } marked good`;
    },

    saidHtml() {
      return renderMd(this.current?.said.text || '');
    },

    draftHtml() {
      return renderMd(this.current?.body || '');
    },

    menu() {
      return [{ id: 'discard', label: 'Discard this draft', icon: 'icon-trash', danger: true }];
    },

    /** Who wrote the comment the draft answers; a comment GitHub no longer has is nobody's we can name. */
    who() {
      return this.current?.author ? `@${ this.current.author }` : 'Someone';
    },
  },

  mounted() {
    this.read();
  },

  methods: {
    async read() {
      this.loading = true;
      this.error = '';
      const detail = await prDetail(this.number, this.repo).catch((e) => {
        this.error = `The drafts on #${ this.number } could not be read: ${ e?.message || e }`;

        return null;
      });

      this.rows = draftRows(detail);
      const first = this.rows.findIndex((r) => r.status !== 'approved');

      this.at = first >= 0 ? first : 0;
      this.loading = false;
      this.tell();
    },

    /** The drafts as they stand, for the host. */
    tell() {
      this.$emit('drafts', this.rows.map((r) => ({ id: r.id, status: r.status })));
    },

    go(step) {
      if (!this.rows.length) {
        return;
      }
      this.editing = false;
      this.at = (this.at + step + this.rows.length) % this.rows.length;
    },

    /** The next draft not marked yet after this one, or -1. */
    nextUnmarked() {
      for (let i = 1; i <= this.rows.length; i++) {
        const j = (this.at + i) % this.rows.length;

        if (this.rows[j].status !== 'approved') {
          return j;
        }
      }

      return -1;
    },

    set(id, status) {
      this.rows = this.rows.map((r) => (r.id === id ? { ...r, status } : r));
      this.tell();
    },

    /** Mark this draft good, then move on to the next one still to mark (findings.md's "After Mark good"). */
    async mark() {
      const row = this.current;

      if (!row || this.busy) {
        return;
      }
      this.busy = 'mark';
      this.error = '';
      try {
        await markReplyDraft(this.number, row.id, 'approved', this.repo);
        this.set(row.id, 'approved');
        this.note = 'Marked good';
        this.undo = row.id;
        const next = this.nextUnmarked();

        if (next >= 0) {
          this.at = next;
          this.$nextTick(() => this.focusMark());
        }
      } catch (e) {
        this.error = `That did not mark: ${ e?.message || e }`;
      } finally {
        this.busy = '';
      }
    },

    /** Undo the last mark: the draft goes back to unmarked. */
    async unmark() {
      const id = this.undo;

      if (!id) {
        return;
      }
      this.undo = null;
      this.note = '';
      await markReplyDraft(this.number, id, 'pending', this.repo).catch(() => {});
      this.set(id, 'pending');
    },

    /** The footer's "Mark N good": every draft still unmarked, marked; nothing is posted. */
    async markAll() {
      const pending = this.rows.filter((r) => r.status !== 'approved');

      this.busy = 'mark';
      this.error = '';
      try {
        for (const row of pending) {
          await markReplyDraft(this.number, row.id, 'approved', this.repo);
          this.set(row.id, 'approved');
        }
        this.note = `Marked ${ pending.length } good`;
      } catch (e) {
        this.error = `Not every draft was marked: ${ e?.message || e }`;
      } finally {
        this.busy = '';
      }

      return pending.length;
    },

    focusMark() {
      const button = this.$refs.mark;

      (button?.$el || button)?.focus?.({ preventScroll: false });
    },

    edit() {
      this.text = this.current?.body || '';
      this.editing = true;
    },

    async save() {
      const row = this.current;

      if (!row) {
        return;
      }
      this.busy = 'save';
      try {
        await updateReplyDraft(this.number, row.id, this.text, this.repo);
        this.rows = this.rows.map((r) => (r.id === row.id ? { ...r, body: this.text } : r));
        this.editing = false;
      } catch (e) {
        this.error = `That did not save: ${ e?.message || e }`;
      } finally {
        this.busy = '';
      }
    },

    async onMenu(id) {
      if (id !== 'discard' || !this.current) {
        return;
      }
      const row = this.current;
      const yes = await this.askQuestion({
        title:        'Discard this draft?',
        message:      `The reply drafted to ${ row.author ? `@${ row.author }` : 'the reviewer' } is deleted. Nothing was posted.`,
        confirmLabel: 'Discard',
        danger:       true,
      });

      if (!yes) {
        return;
      }
      await discardReplyDraft(this.number, row.id, this.repo).then(() => {
        this.rows = this.rows.filter((r) => r.id !== row.id);
        this.at = Math.min(this.at, Math.max(0, this.rows.length - 1));
        this.tell();
      }).catch((e) => {
        this.error = `That did not discard: ${ e?.message || e }`;
      });
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="next-up-drafts"
  >
    <UiBanner
      v-if="error"
      color="error"
    >
      {{ error }}
    </UiBanner>
    <Stack
      v-if="loading"
      gap="2"
    >
      <UiSkeleton width="40%" />
      <UiSkeleton width="90%" />
      <UiSkeleton width="70%" />
    </Stack>
    <UiText
      v-else-if="!rows.length"
      as="p"
      tone="muted"
    >
      No drafted replies are left on this pull request.
    </UiText>
    <template v-else-if="current">
      <Row
        gap="2"
        align="center"
        data-testid="next-up-drafts-status"
      >
        <UiText
          size="sm"
          tone="muted"
          role="status"
        >
          {{ status }}
        </UiText>
        <Spacer />
        <UiIconButton
          icon="icon-chevron-left"
          aria-label="Previous draft"
          @click="go(-1)"
        />
        <UiIconButton
          icon="icon-chevron-right"
          aria-label="Next draft"
          @click="go(1)"
        />
      </Row>
      <Row
        gap="2"
        align="center"
      >
        <UiText
          mono
          size="sm"
          tone="muted"
          truncate
          :title="current.place"
        >
          {{ current.place }}
        </UiText>
        <UiBadge
          v-if="current.status === 'approved'"
          size="sm"
          tone="done"
        >
          Good
        </UiBadge>
      </Row>
      <Stack gap="1">
        <UiText
          size="sm"
          tone="muted"
        >
          {{ who }} wrote
        </UiText>
        <UiRichText
          :html="saidHtml"
          size="md"
        />
      </Stack>
      <Box
        v-if="current.code.length"
        scroll="x"
        bordered
        radius="card"
      >
        <UiCodeLines
          :rows="current.code"
          :wrap="false"
          :label="current.place"
        />
      </Box>
      <Stack gap="1">
        <UiText
          size="sm"
          tone="muted"
        >
          Your reply, as it will post
        </UiText>
        <UiTextarea
          v-if="editing"
          v-model="text"
          :rows="6"
          aria-label="Your reply"
        />
        <UiRichText
          v-else
          :html="draftHtml"
          size="lg"
        />
      </Stack>
      <Row
        gap="2"
        align="center"
      >
        <template v-if="editing">
          <UiButton
            variant="primary"
            :busy="busy === 'save'"
            @click="save"
          >
            Save
          </UiButton>
          <UiButton
            variant="tertiary"
            @click="editing = false"
          >
            Cancel
          </UiButton>
        </template>
        <template v-else>
          <UiButton
            ref="mark"
            :variant="current.status === 'approved' ? 'secondary' : 'primary'"
            :busy="busy === 'mark'"
            left-icon="icon-checkmark"
            :data-next-up-focus="current.status === 'approved' ? null : 'mark-good'"
            data-testid="next-up-draft-mark"
            @click="current.status === 'approved' ? go(1) : mark()"
          >
            {{ current.status === 'approved' ? 'Marked good' : 'Mark good' }}
          </UiButton>
          <UiButton
            variant="secondary"
            @click="edit"
          >
            Edit
          </UiButton>
          <UiMenu
            :items="menu"
            @select="onMenu"
          >
            <template #toggle="{ open, toggle }">
              <UiIconButton
                icon="icon-actions"
                aria-label="More for this draft"
                aria-haspopup="menu"
                :aria-expanded="open ? 'true' : 'false'"
                @click="toggle"
              />
            </template>
          </UiMenu>
        </template>
        <Spacer />
        <UiText
          v-if="note"
          size="sm"
          tone="muted"
          role="status"
        >
          {{ note }}
        </UiText>
        <UiButton
          v-if="undo"
          variant="link"
          size="small"
          @click="unmark"
        >
          Undo
        </UiButton>
      </Row>
    </template>
    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </Stack>
</template>
