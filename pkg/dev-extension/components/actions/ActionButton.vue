<script>
/**
 * Every automated action as one split button (the person, 2026-12-01): the face is the place's most likely press, the
 * caret holds every other action the place can run now in the person's order, then the place's own
 * rows that are not actions (Next up's Snooze, Done, look first, leave), and always, last, Edit actions….
 *
 * `button` is action-registry.mjs's `actionButton()` for the place; the host decides what a press does (`run` with
 * the action's id), as it did before this existed. A middle click on the face or on an action opens Edit actions on
 * it. On a phone (`sheet`) the caret opens a sheet from the bottom instead of the menu.
 */
import { defineAsyncComponent } from 'vue';
import { UiSplitButton, UiActionSheet } from '../../ui';
import { loadActions } from '../../actions-store';
import { NarrowMixin } from '../../design/narrow';

const EditActionsModal = defineAsyncComponent(() => import('./EditActionsModal.vue'));

/** The caret's last row, on every action button. */
export const EDIT_ACTIONS_ROW = { id: '__edit', label: 'Edit actions…', icon: 'icon-edit', testid: 'edit-actions' };

export default {
  name: 'ActionButton',

  components: { UiSplitButton, UiActionSheet, EditActionsModal },

  mixins: [NarrowMixin],

  // The host's attributes (a test id, a data mark) go on the split button, not on the sheet or the dialog beside it.
  inheritAttrs: false,

  props: {
    /** `actionButton()`'s answer: `{ context, face, items, empty }`. */
    button: {
      type:     Object,
      required: true,
    },
    /** The placeholders' values here, for the editor's chips and its preview. */
    vars: {
      type:    Object,
      default: () => ({}),
    },
    /** The place's own pick for the face, first, which the editor marks as "face now". */
    prefer: {
      type:    Array,
      default: () => [],
    },
    /**
     * The place's rows that come before the actions, in a group of their own (Next up's Open workspace, always in the
     * same place): SMenu's rows, on the menu and on the phone's sheet alike. Picking one emits `extra`, as `extra`'s do.
     */
    lead: {
      type:    Array,
      default: () => [],
    },
    /** The place's rows that are not actions, SMenu's `{ id, label, icon?, divider? }`: after the actions, before Edit actions…. */
    extra: {
      type:    Array,
      default: () => [],
    },
    /** Those rows as the phone's sheet has them (Next up's Snooze lengths under one "Snooze…"); `extra` when empty. */
    sheetExtra: {
      type:    Array,
      default: () => [],
    },
    /** The caret opens a sheet from the bottom rather than a menu: on a phone, unless the place says otherwise. */
    sheet: {
      type:    [Boolean, String],
      default: 'auto',
    },
    /** The sheet's title: what the actions are about. */
    sheetTitle: {
      type:    String,
      default: '',
    },
    /** The face's accessible name, when the place can say more than its label. */
    label: {
      type:    String,
      default: '',
    },
    variant: {
      type:    String,
      default: 'secondary',
    },
    block: {
      type:    Boolean,
      default: false,
    },
    small: {
      type:    Boolean,
      default: false,
    },
    busy: {
      type:    Boolean,
      default: false,
    },
    done: {
      type:    Boolean,
      default: false,
    },
    doneLabel: {
      type:    String,
      default: '',
    },
    disabled: {
      type:    Boolean,
      default: false,
    },
    faceDisabled: {
      type:    Boolean,
      default: false,
    },
    rightIcon: {
      type:    String,
      default: '',
    },
    /** Whether the face starts the agent: its icon says so. The place knows, since the same action may only go there. */
    agent: {
      type:    Boolean,
      default: false,
    },
    /** Hover text for the whole control, as Workbench's own tooltip. */
    title: {
      type:    String,
      default: '',
    },
    testid: {
      type:    String,
      default: '',
    },
    moreLabel: {
      type:    String,
      default: '',
    },
    menuMin: {
      type:    String,
      default: '',
    },
    menuMax: {
      type:    String,
      default: '',
    },
    pulse: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['run', 'extra'],

  data() {
    return {
      editing: false, editId: '', sheetOpen: false, sheetFrom: null,
    };
  },

  computed: {
    face() {
      return this.button?.face || null;
    },

    /** The one choice the face is: the action, or Edit actions… on a button the person emptied. */
    options() {
      return this.face ? [{ id: `f:${ this.face.id }`, label: this.face.label }] : [{ id: EDIT_ACTIONS_ROW.id, label: EDIT_ACTIONS_ROW.label }];
    },

    /** The place's leading rows, as the caret's: picked as its own rows are. */
    leadRows() {
      return (this.lead || []).map((row) => ({ ...row, id: `x:${ row.id }` }));
    },

    /** The caret: the place's leading rows, every action offered now, the place's own rows, then Edit actions…. */
    menu() {
      // The face is on the button already, so its row is not repeated under it.
      const items = (this.button?.items || []).filter((item) => !item.isFace);
      const actions = items.flatMap((item, i) => [
        ...(i && (item.group || '') !== (items[i - 1].group || '') ? [{ id: `a:divider-${ i }`, divider: true }] : []),
        {
          id: `a:${ item.id }`, label: item.label, testid: `action-${ item.id }`, ...(item.icon ? { icon: item.icon } : {}), ...(item.description ? { description: item.description } : {}), ...(item.disabled ? { disabled: true } : {}), ...(item.danger ? { danger: true } : {}),
        },
      ]);
      const own = (this.extra || []).map((row) => ({ ...row, id: `x:${ row.id }` }));
      const rows = [...this.leadRows, ...(this.leadRows.length && actions.length ? [{ id: '__lead', divider: true }] : []), ...actions];

      if (own.length) {
        rows.push(...(rows.length ? [{ id: '__own', divider: true }] : []), ...own);
      }
      rows.push(...(rows.length ? [{ id: '__last', divider: true }] : []), EDIT_ACTIONS_ROW);

      return rows;
    },

    /** The same rows for the phone's sheet. */
    sheetItems() {
      const own = (this.sheetExtra.length ? this.sheetExtra : this.extra || []).map((row) => ({
        ...row, id: `x:${ row.id }`, ...(row.children ? { children: row.children.map((child) => ({ ...child, id: `x:${ child.id }` })) } : {}),
      }));
      const actions = this.menu.filter((row) => String(row.id).startsWith('a:')).map((row) => (row.divider ? row : {
        id: row.id, label: row.label, ...(row.icon ? { icon: row.icon } : {}), ...(row.description ? { description: row.description } : {}), ...(row.disabled ? { disabled: true } : {}), ...(row.danger ? { danger: true } : {}),
      }));

      return [
        ...this.leadRows,
        ...(this.leadRows.length && actions.length ? [{ id: '__lead', divider: true }] : []),
        ...actions,
        ...(own.length ? [...(this.leadRows.length || actions.length ? [{ id: '__own', divider: true }] : []), ...own] : []),
        ...(this.leadRows.length || actions.length || own.length ? [{ id: '__last', divider: true }] : []),
        { id: EDIT_ACTIONS_ROW.id, label: EDIT_ACTIONS_ROW.label, icon: EDIT_ACTIONS_ROW.icon },
      ];
    },

    /** Whether the caret opens the sheet now. */
    useSheet() {
      return this.sheet === 'auto' ? !!this.narrow : !!this.sheet;
    },

    /** With nothing to do but delete the work, the button is still there, as Edit actions…, with Delete in its caret. */
    shown() {
      return !!this.face || !!this.button?.empty || (this.button?.items || []).some((item) => !item.disabled);
    },
  },

  mounted() {
    loadActions();
  },

  methods: {
    pick(id) {
      const at = String(id || '');

      if (at === EDIT_ACTIONS_ROW.id) {
        this.openEditor();
      } else if (at.startsWith('f:') || at.startsWith('a:')) {
        this.$emit('run', at.slice(2));
      } else if (at.startsWith('x:')) {
        this.$emit('extra', at.slice(2));
      }
    },

    /** A middle click on the face or on an action: Edit actions, with that action in the editor. */
    middle(id) {
      const at = String(id || '');

      if (at.startsWith('f:') || at.startsWith('a:')) {
        this.openEditor(at.slice(2));
      }
    },

    /** Edit actions for this place, with `id` in the editor when one is named. */
    openEditor(id = '') {
      this.editId = typeof id === 'string' ? id : '';
      this.editing = true;
    },

    openSheet(caret) {
      this.sheetFrom = caret || null;
      this.sheetOpen = true;
    },

    sheetPick(id) {
      this.closeSheet();
      this.pick(id);
    },

    closeSheet() {
      const back = this.sheetFrom;

      this.sheetOpen = false;
      this.sheetFrom = null;
      this.$nextTick(() => back?.focus?.());
    },
  },
};
</script>

<template>
  <UiSplitButton
    v-if="shown"
    :options="options"
    :value="options[0].id"
    :menu="menu"
    :menu-min="menuMin"
    :menu-max="menuMax"
    :label="label || options[0].label"
    :variant="variant"
    :block="block"
    :small="small"
    :busy="busy"
    :done="done"
    :done-label="doneLabel"
    :disabled="disabled"
    :face-disabled="faceDisabled"
    :left-icon="agent && face ? 'icon-ai' : ''"
    :right-icon="rightIcon"
    :title="title"
    :testid="testid"
    :more-sheet="useSheet"
    :more-label="moreLabel"
    :pulse="pulse"
    v-bind="$attrs"
    data-action-button
    :data-action-context="button.context ? button.context.id : ''"
    @pick="pick"
    @middle="middle"
    @more="openSheet"
  >
    <slot :face="face">
      {{ options[0].label }}
    </slot>
  </UiSplitButton>
  <UiActionSheet
    v-if="sheetOpen"
    :title="sheetTitle || (button.context ? button.context.name : '')"
    :items="sheetItems"
    @pick="sheetPick"
    @close="closeSheet"
  />
  <EditActionsModal
    v-if="editing && button.context"
    :context="button.context.id"
    :vars="vars"
    :prefer="prefer.length ? prefer : (face ? [face.id] : [])"
    :initial="editId"
    @close="editing = false"
  />
</template>
