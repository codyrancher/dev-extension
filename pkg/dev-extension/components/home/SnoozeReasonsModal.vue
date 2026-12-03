<script>
/**
 * Snooze with a reason (snooze-reasons.mjs, 2026-12-02), in one modal with two views:
 *   - `pick`, for a card: the person's reasons, one press each, or a new one typed; the card sleeps until it changes;
 *   - `edit`, "Edit reasons": every reason's name to change, and Delete, which brings its snoozed cards back.
 * The widget does the writes (NextUpWidget: home/next-up-run.ts saveSnoozeReasons); this only asks.
 */
import {
  Box, Row, Spacer, Stack, UiBadge, UiButton, UiChip, UiDot, UiHeading, UiIconButton, UiInput, UiMenuItem, UiModal, UiPopover, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import {
  reasonName, reasonNamed, editReasonsProblem, REASON_NAME_MAX,
} from '../../snooze-reasons.mjs';

export default {
  name: 'SnoozeReasonsModal',

  components: {
    Box, Row, Spacer, Stack, UiBadge, UiButton, UiChip, UiDot, UiHeading, UiIconButton, UiInput, UiMenuItem, UiModal, UiPopover, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** `pick` (a card to snooze) or `edit` (the reasons themselves). */
    mode: {
      type:    String,
      default: 'pick',
    },
    /** The card's title, in pick: what is being snoozed. */
    title: {
      type:    String,
      default: '',
    },
    /** The person's reasons (snoozeReasons): `{ id, name }` each, the most recently used first. */
    reasons: {
      type:    Array,
      default: () => [],
    },
    /** How many cards each reason has asleep, by id. */
    asleep: {
      type:    Object,
      default: () => ({}),
    },
    /** A write on its way, and why the last one did not happen. */
    busy: {
      type:    Boolean,
      default: false,
    },
    error: {
      type:    String,
      default: '',
    },
  },

  emits: ['snooze', 'save', 'close'],

  data() {
    return {
      view: this.mode, typed: '', names: {}, deleted: [], removing: '', REASON_NAME_MAX, lastTry: null,
    };
  },

  computed: {
    /** A snooze that could not be saved, waiting to be tried again (the main button says so). */
    retrying() {
      return !!this.error && !!this.lastTry;
    },

    /** The name a typed reason is kept as. */
    keptName() {
      return reasonName(this.typed);
    },

    /** The reason the typed name already is, if any: Snooze uses it rather than adding a second of that name. */
    typedReason() {
      return reasonNamed(this.reasons, this.typed);
    },

    edits() {
      return { names: this.names, deleted: this.deleted };
    },

    problem() {
      return editReasonsProblem(this.reasons, this.edits);
    },

    changed() {
      return this.deleted.length > 0 || this.reasons.some((r) => this.names[r.id] !== undefined && reasonName(this.names[r.id]) !== r.name);
    },

    modalTitle() {
      return this.view === 'edit' ? 'Edit reasons' : 'Snooze until it changes';
    },

    /** What frames it: the modal's props on a desktop, the bottom sheet's on a phone. */
    frame() {
      return this.narrow
        ? { open: true, sheet: true, 'aria-label': this.modalTitle }
        : {
          width: 'sm', title: this.modalTitle, testid: 'snooze-reasons',
        };
    },

    /** The footer's controls, the same in either frame: Edit reasons… or Back on the left, Cancel and Save on the right. */
    footer() {
      const editing = this.view === 'edit';

      return [
        ...(!editing && this.reasons.length ? [{
          key: 'edit', variant: 'link', size: 'small', flush: true, label: 'Edit reasons…', testid: 'snooze-reasons-edit-open', press: this.toEdit,
        }] : []),
        ...(editing && this.mode === 'pick' ? [{
          key: 'back', variant: 'link', size: 'small', flush: true, leftIcon: 'chevron-left', label: 'Back', press: this.back,
        }] : []),
        { key: 'spacer', spacer: true },
        {
          key: 'cancel', variant: 'secondary', label: 'Cancel', press: () => (editing && this.mode === 'pick' ? this.back() : this.$emit('close')),
        },
        ...(editing ? [{
          key: 'save', variant: 'primary', label: this.error ? 'Try again' : 'Save', disabled: !this.changed || !!this.problem || this.busy, testid: 'snooze-reasons-save', press: this.save,
        }] : []),
      ];
    },
  },

  watch: {
    /** Typing after a save that failed is a new snooze, not that one again: the button says Snooze. */
    typed() {
      if (this.error) {
        this.lastTry = null;
      }
    },
  },

  mounted() {
    this.focusFirst();
  },

  methods: {
    focusFirst() {
      this.$nextTick(() => {
        const el = this.view === 'pick' && !this.reasons.length ? this.$refs.typed?.$el?.querySelector('input') : null;

        el?.focus();
      });
    },

    count(id) {
      return Number(this.asleep[id]) || 0;
    },

    /** "2 snoozed", or nothing for a reason no card has (the design review: "none snoozed" was noise). */
    countSay(id) {
      const n = this.count(id);

      return n ? `${ n } snoozed` : '';
    },

    /** The last snooze asked for, asked again after it could not be saved. */
    tryAgain() {
      if (this.lastTry && !this.busy) {
        this.$emit('snooze', this.lastTry);
      }
    },

    pick(reason) {
      if (!this.busy) {
        this.lastTry = { id: reason.id };
        this.$emit('snooze', this.lastTry);
      }
    },

    snoozeTyped() {
      const name = reasonName(this.typed);

      if (!name || this.busy) {
        return;
      }
      this.lastTry = this.typedReason ? { id: this.typedReason.id } : { name };
      this.$emit('snooze', this.lastTry);
    },

    nameOf(r) {
      return this.names[r.id] ?? r.name;
    },

    rename(r, value) {
      this.names = { ...this.names, [r.id]: value };
    },

    remove(id) {
      this.deleted = [...new Set([...this.deleted, id])];
      this.removing = '';
    },

    keep(id) {
      this.deleted = this.deleted.filter((d) => d !== id);
    },

    toEdit() {
      this.view = 'edit';
    },

    back() {
      this.names = {};
      this.deleted = [];
      this.removing = '';
      if (this.mode === 'pick') {
        this.view = 'pick';
      } else {
        this.$emit('close');
      }
    },

    save() {
      if (!this.busy && this.changed && !this.problem) {
        this.$emit('save', { names: { ...this.names }, deleted: [...this.deleted] });
      }
    },
  },
};
</script>

<template>
  <!--
    A modal on a desktop; on a phone the kit's bottom sheet, as tall as what it holds (the design review: the full-screen
    modal was two-thirds empty), opened from the sheet the card's caret already is.
  -->
  <component
    :is="narrow ? 'UiPopover' : 'UiModal'"
    v-bind="frame"
    @close="$emit('close')"
  >
    <Box
      v-bind="narrow ? { pad: 4, maxHeight: '90vh', scroll: 'y' } : {}"
      :data-testid="narrow ? 'snooze-reasons' : null"
    >
    <Stack :gap="narrow ? 4 : 0">
    <UiHeading
      v-if="narrow"
      :level="3"
    >
      {{ modalTitle }}
    </UiHeading>
    <!-- Pick: the reasons, one press each, then a new one typed. -->
    <Stack
      v-if="view === 'pick'"
      gap="4"
    >
      <Stack gap="1">
        <UiText
          v-if="title"
          size="sm"
          weight="semibold"
          data-testid="snooze-reasons-card"
        >
          {{ title }}
        </UiText>
        <UiText
          as="p"
          size="sm"
          tone="secondary"
        >
          It moves to Snoozed. When there is a new commit, or someone else’s comment or review, it comes back with a note
          saying why.
        </UiText>
      </Stack>
      <!-- On a phone the list scrolls on its own, so the new reason and the buttons stay in sight (the design review). -->
      <Box
        v-if="reasons.length"
        v-bind="narrow ? { maxHeight: '40vh', scroll: 'y' } : {}"
      >
      <Stack
        gap="1"
        role="group"
        aria-label="Your reasons"
        data-testid="snooze-reasons-list"
      >
        <UiText
          size="xs"
          weight="semibold"
          tone="muted"
        >
          Your reasons
        </UiText>
        <!-- On a phone the reasons wrap side by side, each a chip in its color: ten in a few lines, nothing hidden below. -->
        <Row
          v-if="narrow"
          gap="2"
          wrap
        >
          <UiChip
            v-for="r in reasons"
            :key="r.id"
            size="sm"
            :color="r.color"
            :selected="!!typedReason && typedReason.id === r.id"
            :disabled="busy"
            :data-testid="`snooze-reason-${ r.id }`"
            @click="pick(r)"
          >
            {{ r.name }}<template v-if="count(r.id)">
              · {{ count(r.id) }}
            </template>
          </UiChip>
        </Row>
        <template v-else>
        <UiMenuItem
          v-for="r in reasons"
          :key="r.id"
          :selected="!!typedReason && typedReason.id === r.id"
          :disabled="busy"
          :data-testid="`snooze-reason-${ r.id }`"
          @click="pick(r)"
        >
          <!-- The label as wide as its name, as on a card, and its count right after it (the design review). -->
          <Row
            gap="2"
            align="center"
            wrap
          >
            <UiBadge
              size="sm"
              :color="r.color"
            >
              {{ r.name }}
            </UiBadge>
            <UiText
              v-if="count(r.id)"
              size="xs"
              tone="muted"
              tabular
            >
              {{ countSay(r.id) }}
            </UiText>
          </Row>
        </UiMenuItem>
        </template>
      </Stack>
      </Box>
      <Stack gap="1">
        <UiText
          size="xs"
          weight="semibold"
          tone="muted"
        >
          {{ reasons.length ? 'Or a new reason' : 'A reason' }}
        </UiText>
        <Row
          gap="2"
          align="center"
        >
          <Box fill>
            <UiInput
              ref="typed"
              v-model="typed"
              placeholder="Name a new reason"
              aria-label="A new reason"
              data-testid="snooze-reason-new"
              @keydown.enter="snoozeTyped"
            />
          </Box>
          <!-- After a save that failed, the one way to try it again (the design review: a link beside it made two). -->
          <UiButton
            variant="primary"
            :disabled="busy || (!retrying && !typed.trim())"
            data-testid="snooze-reason-new-snooze"
            @click="retrying ? tryAgain() : snoozeTyped()"
          >
            {{ retrying ? 'Try again' : 'Snooze' }}
          </UiButton>
        </Row>
        <!-- Said while typing, not found after: a long name is kept to its first words. -->
        <UiText
          v-if="!typedReason && typed.trim().length > REASON_NAME_MAX"
          size="xs"
          tone="muted"
          data-testid="snooze-reason-too-long"
        >
          Kept as “{{ keptName }}”: a reason is {{ REASON_NAME_MAX }} characters at most.
        </UiText>
        <UiText
          v-if="typedReason"
          size="xs"
          tone="muted"
        >
          That is your reason “{{ typedReason.name }}”, marked above: Snooze uses it.
        </UiText>
      </Stack>
      <Row
        v-if="error"
        gap="2"
        align="baseline"
        wrap
      >
        <UiText
          size="sm"
          tone="error"
          role="alert"
        >
          {{ error }}
        </UiText>
      </Row>
    </Stack>

    <!-- Edit: each reason's name, and Delete, which brings its cards back. -->
    <Stack
      v-else
      gap="4"
    >
      <UiText
        as="p"
        size="sm"
        tone="secondary"
      >
        A new name stays on every card snoozed with it. Deleting a reason brings its snoozed cards back.
      </UiText>
      <UiText
        v-if="!reasons.length"
        size="sm"
        tone="muted"
      >
        No reasons yet. Snooze a card with a reason to add one.
      </UiText>
      <Box
        v-else
        v-bind="narrow ? { maxHeight: '50vh', scroll: 'y' } : {}"
      >
      <Stack
        gap="2"
        data-testid="snooze-reasons-edit"
      >
        <Stack
          v-for="r in reasons"
          :key="r.id"
          gap="1"
          :data-testid="`snooze-reason-edit-${ r.id }`"
        >
          <Row
            v-if="deleted.includes(r.id)"
            gap="2"
            align="center"
          >
            <Box
              fill
              min-width="0"
            >
              <UiText
                size="sm"
                tone="muted"
              >
                “{{ r.name }}” is deleted on Save{{ count(r.id) ? `, and its ${ count(r.id) === 1 ? 'card returns' : `${ count(r.id) } cards return` } to your list` : '' }}.
              </UiText>
            </Box>
            <UiButton
              variant="link"
              size="small"
              flush
              @click="keep(r.id)"
            >
              Undo
            </UiButton>
          </Row>
          <template v-else>
            <Row
              gap="2"
              align="center"
            >
              <UiDot
                size="sm"
                :color="r.color"
              />
              <Box
                fill
                min-width="0"
              >
                <UiInput
                  :model-value="nameOf(r)"
                  size="sm"
                  :aria-label="`The reason ${ r.name }`"
                  @update:model-value="rename(r, $event)"
                  @keydown.enter="save"
                />
              </Box>
              <UiText
                v-if="count(r.id)"
                size="xs"
                tone="muted"
                tabular
              >
                {{ countSay(r.id) }}
              </UiText>
              <UiIconButton
                icon="icon-trash"
                :aria-label="`Delete the reason ${ r.name }`"
                :aria-expanded="removing === r.id ? 'true' : 'false'"
                :data-testid="`snooze-reason-delete-${ r.id }`"
                @click="removing = removing === r.id ? '' : r.id"
              />
            </Row>
            <!-- Asked under the name, so the field keeps its width (the design review). -->
            <Row
              v-if="removing === r.id"
              gap="2"
              align="center"
              wrap
              role="group"
              :aria-label="`Delete the reason ${ r.name }?`"
            >
              <!-- Under the field, not under the dot. -->
              <Box
                min-width="8px"
                :shrink="false"
              />
              <UiButton
                variant="danger"
                size="xs"
                :data-testid="`snooze-reason-delete-yes-${ r.id }`"
                @click="remove(r.id)"
              >
                {{ count(r.id) ? `Delete and unsnooze ${ count(r.id) }` : 'Delete' }}
              </UiButton>
              <UiButton
                variant="secondary"
                size="xs"
                @click="removing = ''"
              >
                Keep
              </UiButton>
            </Row>
          </template>
        </Stack>
      </Stack>
      </Box>
      <UiText
        v-if="problem || error"
        size="sm"
        tone="error"
        role="alert"
      >
        {{ problem || error }}
      </UiText>
    </Stack>

    <Row
      v-if="narrow"
      gap="2"
      align="center"
      wrap
    >
      <template
        v-for="b in footer"
        :key="b.key"
      >
        <Spacer v-if="b.spacer" />
        <UiButton
          v-else
          :variant="b.variant"
          :size="b.size"
          :flush="b.flush"
          :left-icon="b.leftIcon"
          :disabled="b.disabled"
          :data-testid="b.testid"
          @click="b.press"
        >
          {{ b.label }}
        </UiButton>
      </template>
    </Row>
    </Stack>
    </Box>

    <template
      v-if="!narrow"
      #footer
    >
      <Row
        gap="2"
        align="center"
        fill
      >
        <template
          v-for="b in footer"
          :key="b.key"
        >
          <Spacer v-if="b.spacer" />
          <UiButton
            v-else
            :variant="b.variant"
            :size="b.size"
            :flush="b.flush"
            :left-icon="b.leftIcon"
            :disabled="b.disabled"
            :data-testid="b.testid"
            @click="b.press"
          >
            {{ b.label }}
          </UiButton>
        </template>
      </Row>
    </template>
  </component>
</template>
