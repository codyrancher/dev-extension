<script>
// One titled column of rows: a heading with a create control, rows with a state dot and a
// delete, and a line for when there are none.
//
// It exists because the product has two of these columns and they were two different pieces of
// markup. The sidebar's workspaces had a dot, a create and a two-step delete; the conversation
// list beside a workspace had a dot it computed itself, a create button in a different place and
// no delete at all, so a conversation could be opened and never closed. They are the same thing
// and they are now the same component.
//
// The metrics are Rancher's own, kept from the sidebar this was lifted out of: the shell's nav
// rows are 33px tall with a 16px left inset and 14px labels on a 16px line
// (components/nav/Group.vue), and $space-s is its small step. Nothing here is picked to match a
// screenshot.
//
// Not the shell's `nav/Type.vue` or `nav/Group.vue`, and both were tried. Type renders its own
// `<li>`, so a row that needs a dot before the link and a delete after it ends up with an `<li>`
// inside an `<li>`; Group renders its children through Type with no slot between them, so
// neither a dot nor a delete can reach a row at all.
import NavHead from './NavHead.vue';
import { colorForState, stateDisplay } from '@shell/plugins/dashboard-store/resource-class';
import HoverCard from './HoverCard.vue';
import CliMark from './CliMark.vue';
import hoverCard from './hover-card';
import {
  Box, Row, Stack, UiDot, UiIcon, UiIconButton, UiInput, UiNavItem, UiSpinner, UiText,
} from '../ui';

// A status tone to the dot colour that matches its status text. The same palette the detail line
// uses (see the `&__detail--<tone>` and `&__dot--<tone>` rules, and workspace-status Tone), so a
// running row reads one colour top to bottom rather than the pod's green beside an amber status.
const TONE_DOT = {
  green:     'dev-list__dot--green',
  asking:    'dev-list__dot--asking',
  attention: 'dev-list__dot--attention',
  waiting:   'dev-list__dot--waiting',
  working:   'dev-list__dot--working',
  muted:     'dev-list__dot--muted',
};

export default {
  name: 'DevList',

  components: {
    Box, CliMark, HoverCard, NavHead, Row, Stack, UiDot, UiIcon, UiIconButton, UiInput, UiNavItem, UiSpinner, UiText,
  },

  mixins: [hoverCard],

  emits: ['select', 'create', 'delete', 'rename'],

  props: {
    /**
     * No heading row: the host draws it, outside whatever scrolls - the sidebar keeps its
     * Workspaces heading and its + above the scrolling rows.
     */
    headless: {
      type:    Boolean,
      default: false,
    },

    /**
     * The heading. Uppercased by the stylesheet, so pass it in its ordinary case.
     *
     * Empty is allowed and means the column is named by whatever is above it: the heading row
     * stays, because the create control lives in it, and only the words go.
     */
    label: {
      type:    String,
      default: '',
    },

    /** The heading's glyph, from Rancher's icon font. */
    icon: {
      type:    String,
      default: '',
    },

    /**
     * A brand image for the heading instead of a glyph, by file name in the shell's assets.
     *
     * Which is the only way to use Rancher's own mark: it is an SVG rather than a character in
     * the icon font, so there is no class that draws it. BrandImage is what the shell's own
     * header uses, so a Rancher with custom branding gets its logo here too.
     */
    logo: {
      type:    String,
      default: '',
    },

    /**
     * The rows: `{ key, label, state, to, fixed }`.
     *
     * `fixed` marks a row that is not one of the things the list is a list of - the workspace's
     * own shell among its conversations - which gets neither a rename nor a delete.
     *
     * `state` is a Rancher state name, so the dot is the same colour it would be in a table.
     * `to` makes the row a link; a row without one is a button and selecting it is an event,
     * which is the difference between a workspace (a page) and a conversation (a pane).
     */
    rows: {
      type:    Array,
      default: () => [],
    },

    /** The key of the row that is selected. */
    current: {
      type:    [String, Number],
      default: '',
    },

    /** Where the heading's create control goes, when it is a link rather than an event. */
    createTo: {
      type:    Object,
      default: null,
    },

    /** What the create control says. No label, no control. */
    /** Passed to NavHead: kinds this section can make, which turn `+` into a split button. */
    createOptions: {
      type:    Array,
      default: () => [],
    },
    createValue: {
      type:    String,
      default: '',
    },
    createLabel: {
      type:    String,
      default: '',
    },

    /** Whether rows can be deleted. The confirm step is this component's. */
    /**
     * A page's list rather than a column's: each row runs the page's width, with the whole title (`row.full`) and, beside
     * its stage, what the card says (`row.words`), and the card opens under the row rather than off its far edge.
     */
    wide: {
      type:    Boolean,
      default: false,
    },
    deletable: {
      type:    Boolean,
      default: false,
    },

    /**
     * Whether rows can be renamed, in place: a pencil on the row, then the name is an input
     * until Enter or a click away. On the row itself rather than in a control below the list,
     * because the name being changed is the thing being pointed at.
     */
    renamable: {
      type:    Boolean,
      default: false,
    },

    /**
     * Optional headings inside the list: `{ id, label, icon, rows }`, drawn in order with a
     * small heading above each. The sidebar splits a workspace app's rows by the part you play
     * in them; the list is still one list, because the app is still one thing.
     *
     * Groups with no rows are left out. With no groups the list draws `rows` as it always has.
     */
    groups: {
      type:    Array,
      default: () => [],
    },

    empty: {
      type:    String,
      default: 'None yet',
    },

    /**
     * A word about the heading's state, which colours it. '' is the ordinary case.
     *
     * The sidebar uses it to say that a cluster is running out of room, which is a thing worth
     * seeing without opening anything.
     */
    tone: {
      type:    String,
      default: '',
    },
  },

  computed: {
    /** What to draw: the groups that have rows, or one nameless block holding `rows`. */
    blocks() {
      const groups = this.groups.filter((group) => group.rows?.length);

      return groups.length ? groups : [{ id: '', label: '', rows: this.rows }];
    },

    /** Whether there is anything at all to draw, groups or not. */
    anyRows() {
      return this.blocks.some((block) => block.rows.length);
    },
  },

  data() {
    return {
      renaming: '',
      draft:    '',
      /**
       * Rows whose delete has been asked for and not yet finished.
       *
       * A delete is not instant - the Installation has to tear down what it deployed before it
       * can go - and until this existed the UI said nothing at all about that: the tick was
       * pressed, the controls went back to how they started, and the row sat there looking
       * exactly like a row nobody had touched. There was no way to tell "still working" from
       * "silently failed", which is the difference somebody actually needs.
       *
       * Held here rather than derived from the row's state, because the state comes from a poll
       * and the poll is seconds behind the press.
       */
      deleting:   {},
    };
  },

  methods: {
    /**
     * The dot's colour, from Rancher's own state colours, with one deliberate exception.
     *
     * `colorForState('stopped')` is error red, because in the rest of Rancher a stopped thing is
     * a thing that stopped. Here it is something someone pressed Stop on, which is the ordinary
     * way to leave one, and a red dot next to it says the same thing as the red dot next to a
     * crash loop. Muted is what the nav already uses for "nothing to report".
     */
    dotClass(row) {
      if (this.isDeleting(row)) {
        // Red, and pulsing (see the CSS): this is a destructive state in progress, which is
        // what the colour means everywhere else in the nav.
        return 'text-error';
      }

      // A workspace that is not running is coloured by its lifecycle: stopped is muted (someone
      // pressed Stop, the ordinary way to leave one), the rest are Rancher's own state colours.
      if (row.state && row.state !== 'running') {
        return row.state === 'stopped' ? 'text-muted' : colorForState(row.state);
      }

      // A running row - or a conversation, which has no run state of its own - is coloured by
      // what its status is, so the dot reads the same colour as the words beneath it: one status,
      // one colour, rather than a running pod's green beside an amber "your pass".
      return TONE_DOT[row.tone] || colorForState(row.state);
    },

    /**
     * What the dot means, in words.
     *
     * The dot's colour says whether the row is waiting on a person (attentionTone); its tooltip
     * said "Running", which is the pod's lifecycle state and the one thing the colour has not
     * been about since it stopped being drawn from `row.state`. A row reading "Developer
     * responded" with nothing running in it, under a tooltip saying Running, is the disagreement
     * this removes. The lifecycle is still the tooltip where it is still the colour: a row that
     * is stopped, erroring or has no status yet is drawn from its state, and says so.
     */
    stateLabel(row) {
      if (this.isDeleting(row)) {
        return 'Deleting';
      }
      if (row.state && row.state !== 'running') {
        return stateDisplay(row.state);
      }

      return row.dotTitle || row.agentTitle || stateDisplay(row.state);
    },

    /**
     * Open a row's card: what it has to say, and what can be done to it.
     *
     * Every row that can be deleted gets one even with nothing to say, because the delete is in
     * the card now - a control that is only there while the pointer is on the row is a control
     * you have to chase, and one that appears and disappears under the pointer is one you press
     * by accident. A row that can neither say anything nor be acted on has no card at all.
     */
    showCard(row, event) {
      if (!row.card && !this.canDelete(row)) {
        return;
      }
      const card = row.card || {};

      this.openCard(row, event, {
        title: card.title || row.label, lines: card.lines || [], links: card.links || [], side: this.wide ? 'below' : undefined,
      });
    },

    /** Delete from the card: the card goes at once, since what it was about is on its way out. */
    removeFromCard(row) {
      this.dropCard();
      this.remove(row);
    },

    /** Whether this row's delete is offered, which is also what gives a plain row a card. */
    canDelete(row) {
      return this.deletable && !row.fixed && !this.isDeleting(row);
    },

    detailClass(row) {
      return `dev-list__detail--${ row.tone || 'muted' }`;
    },

    startRename(row) {
      this.renaming = row.key;
      this.draft = row.label;
      this.$nextTick(() => this.$refs[`rename-${ row.key }`]?.[0]?.focus?.() || this.$refs[`rename-${ row.key }`]?.focus?.());
    },

    commitRename(row) {
      const title = this.draft.trim();

      this.renaming = '';

      if (title && title !== row.label) {
        this.$emit('rename', { key: row.key, title });
      }
    },

    remove(row) {
      // Marked before the emit, so the row goes red under the finger that pressed it rather
      // than on the next poll.
      this.deleting = { ...this.deleting, [row.key]: Date.now() };
      this.$emit('delete', row.key);
    },

    /** Whether this row is mid-delete: asked for, and still here. */
    isDeleting(row) {
      return !!this.deleting[row.key];
    },

    dotTone(row) {
      if (this.isDeleting(row)) {
        return 'error';
      }
      const map = {
        green: 'done', asking: 'asking', attention: 'attention', waiting: 'waiting', working: 'working', muted: 'muted',
      };

      if (row.state && row.state !== 'running') {
        if (row.state === 'stopped') {
          return 'muted';
        }
        const cls = colorForState(row.state);

        if (cls.includes('success')) {
          return 'done';
        }
        if (cls.includes('warning')) {
          return 'attention';
        }
        if (cls.includes('error')) {
          return 'error';
        }
        if (cls.includes('info')) {
          return 'accent';
        }

        return 'muted';
      }

      return map[row.tone] || 'muted';
    },

    detailTone(row) {
      const map = {
        green: 'done', asking: 'asking', attention: 'attention', waiting: 'waiting', working: 'working', muted: 'muted',
      };

      return map[row.tone] || 'muted';
    },
  },
};
</script>

<template>
  <Box as="section">
    <NavHead
      v-if="!headless"
      :label="label"
      :icon="icon"
      :logo="logo"
      :tone="tone"
      :create-label="createLabel"
      :create-to="createTo"
      :create-options="createOptions"
      :create-value="createValue"
      @create="$emit('create', $event)"
    />

    <Stack gap="1">
      <template
        v-for="block in blocks"
        :key="block.id || 'all'"
      >
        <UiNavItem
          v-if="block.label"
          as="div"
          compact
        >
          <template
            v-if="block.icon"
            #glyph
          >
            <UiIcon
              :name="block.icon"
              size="xs"
              tone="muted"
            />
          </template>
          <template #name>
            <UiText
              size="xs"
              weight="semibold"
              tone="muted"
              uppercase
            >
              {{ block.label }}
            </UiText>
          </template>
        </UiNavItem>
        <UiNavItem
          v-for="row in block.rows"
          :key="row.key"
          :as="renaming === row.key ? 'div' : (row.to ? 'router-link' : 'button')"
          :to="renaming === row.key ? null : row.to"
          :tall="!wide && !!(row.detail || row.reserveDetail)"
          :list-row="wide"
          :current="row.key === current"
          :pulse="!!row.unread"
          @click="renaming !== row.key && !row.to && $emit('select', row.key)"
          @mouseenter="showCard(row, $event)"
          @mouseleave="hideCard"
        >
          <template #glyph>
            <UiDot
              v-clean-tooltip="stateLabel(row)"
              size="md"
              :tone="dotTone(row)"
              :pulse="isDeleting(row)"
            />
          </template>
          <template #name>
            <UiInput
              v-if="renaming === row.key"
              :ref="`rename-${ row.key }`"
              v-model="draft"
              :aria-label="`Rename ${ row.label }`"
              @keydown.enter.prevent="commitRename(row)"
              @keydown.esc.prevent="renaming = ''"
              @focusout="commitRename(row)"
              @click.stop
            />
            <Row
              v-else
              gap="1"
              align="center"
            >
              <CliMark
                v-if="row.mark"
                :mark="row.mark"
                :size="12"
              />
              <UiText
                :weight="row.key === current ? 'semibold' : 'normal'"
                truncate
                :title="row.card ? null : (row.title || row.label)"
                @dblclick.prevent="renamable && !row.fixed && startRename(row)"
              >
                {{ wide && row.full ? row.full : row.label }}
              </UiText>
              <!-- The pulse says it to the eye (2026-11-27: it replaced a "new" badge); this says it aloud. -->
              <UiText
                v-if="row.unread"
                sr-only
              >
                , something new you have not seen
              </UiText>
            </Row>
          </template>
          <template
            v-if="row.detail"
            #detail
          >
            <Row
              gap="1"
              align="center"
            >
              <UiText
                size="xs"
                :tone="detailTone(row)"
                nowrap
              >
                {{ row.detail }}
              </UiText>
              <UiText
                v-if="wide && row.words"
                size="xs"
                tone="muted"
                truncate
              >
                · {{ row.words }}
              </UiText>
            </Row>
          </template>
          <template
            v-if="isDeleting(row) || (renamable && !row.fixed && renaming !== row.key)"
            #trail
          >
            <UiSpinner
              v-if="isDeleting(row)"
              size="sm"
              label="Deleting"
            />
            <UiIconButton
              v-if="renamable && !row.fixed && renaming !== row.key"
              v-clean-tooltip="`Rename ${ row.label }`"
              icon="icon-edit"
              size="sm"
              :aria-label="`Rename ${ row.label }`"
              @click.stop="startRename(row)"
            />
          </template>
        </UiNavItem>
      </template>

      <Box
        v-if="!anyRows"
        pad="2"
      >
        <UiText
          size="sm"
          tone="muted"
        >
          <!-- A host may say more than a sentence here, a link to where the rows come from (the Workspaces page, N13). -->
          <slot name="empty">
            {{ empty }}
          </slot>
        </UiText>
      </Box>
    </Stack>
    <HoverCard
      v-if="card"
      :card="card"
      @keep="keepCard"
      @hide="hideCard"
      @drop="dropCard"
    >
      <template
        v-if="canDelete(card.item)"
        #actions
      >
        <UiIconButton
          icon="icon-delete"
          :aria-label="`Delete ${ card.item.label }`"
          tone="error"
          size="sm"
          bleed
          @click="removeFromCard(card.item)"
        />
      </template>
    </HoverCard>
  </Box>
</template>

