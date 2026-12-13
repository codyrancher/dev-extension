<script>
// Visual List editor for `nav` hooks (`reviews/phase3-plan-design.md` §2, `design.md` §5, `N-7`).
// Edits `bar` and `menu` entries via UiList/UiListRow `reorderable`, inline UiInput rename,
// Hide/Show/Remove, kept-entry guard (`hooks`, `live`, `back-to-rancher`), and "Add an entry" modal.
// Code-form `nav` hooks show a read-only List under a notice with "Edit as a list instead" conversion.
import {
  KEPT_MENU_IDS,
  buildStockBarEntries,
  buildStockMenuEntries,
} from '../../hooks/nav-surface.mjs';
import {
  isNavYaml,
  parseNavYaml,
  serializeNavYaml,
  buildNavListFromRendered,
} from '../../hooks/nav-yaml.mjs';
import HookNavAddModal from './HookNavAddModal.vue';
import {
  Grid, Row, Section, Stack, UiBadge, UiButton, UiDialog, UiInput, UiList, UiListRow,
  UiSplitButton, UiStatusLine, UiText,
} from '../../ui';

const KEPT_SET = new Set(KEPT_MENU_IDS);

function mergeEditableEntries(stockEntries, yamlEntries, keptIds = []) {
  const stockById = new Map((stockEntries || []).map((e) => [e.id, e]));
  const kept = new Set(keptIds);
  const seen = new Set();
  const rows = [];

  for (const item of (Array.isArray(yamlEntries) ? yamlEntries : [])) {
    if (!item || !item.id || seen.has(item.id)) {
      continue;
    }
    seen.add(item.id);
    const base = stockById.get(item.id);
    const isKept = Boolean(base && (base.kept || kept.has(item.id)));

    if (base) {
      rows.push({
        id:           base.id,
        label:        isKept ? base.label : (item.label || base.label),
        defaultLabel: base.label,
        hidden:       isKept ? false : Boolean(item.hidden === true || item.visible === false),
        kept:         isKept,
        custom:       false,
        to:           '',
      });
    } else if (item.to) {
      rows.push({
        id:           item.id,
        label:        item.label || item.id,
        defaultLabel: '',
        hidden:       Boolean(item.hidden === true || item.visible === false),
        kept:         false,
        custom:       true,
        to:           item.to,
      });
    }
  }

  for (const base of (stockEntries || [])) {
    if (!seen.has(base.id)) {
      const isKept = Boolean(base.kept || kept.has(base.id));

      rows.push({
        id:           base.id,
        label:        base.label,
        defaultLabel: base.label,
        hidden:       false,
        kept:         isKept,
        custom:       false,
        to:           '',
      });
    }
  }

  return rows;
}

function serializeEditableRows(rows) {
  return (rows || []).map((row) => {
    const out = { id: row.id };

    if (row.custom) {
      out.label = row.label;
      out.to = row.to;
    } else if (!row.kept && row.label && row.label !== row.defaultLabel) {
      out.label = row.label;
    }
    if (row.hidden && !row.kept) {
      out.hidden = true;
    }

    return out;
  });
}

export default {
  name: 'HookNavEditor',

  components: {
    Grid, Row, Section, Stack, UiBadge, UiButton, UiDialog, UiInput, UiList, UiListRow,
    UiSplitButton, UiStatusLine, UiText, HookNavAddModal,
  },

  props: {
    /** Current `nav` hook source text (YAML list form or JS code form). */
    modelValue: {
      type:    String,
      default: '',
    },

    /** Live preview `{ bar, menu }` entries when available (used for code-to-list conversion). */
    renderedPreview: {
      type:    Object,
      default: null,
    },

    /** Cluster settings for stock bar entry visibility. */
    settings: {
      type:    Object,
      default: () => ({}),
    },
  },

  emits: ['update:modelValue'],

  data() {
    return {
      renamingKey:    '',
      renameDraft:    '',
      addModalTarget: '',
      convertDialog:  false,
      announcement:   '',
    };
  },

  computed: {
    isCodeForm() {
      return Boolean(this.modelValue && !isNavYaml(this.modelValue));
    },

    stockBar() {
      return buildStockBarEntries({ narrow: false, record: true, workspaces: true, settings: this.settings || {} });
    },

    stockMenu() {
      return buildStockMenuEntries({ admin: true, hooksShown: true, whatsNewShown: true, labShown: true, loginName: 'You' });
    },

    parsed() {
      if (this.isCodeForm) {
        return { ok: true, bar: null, menu: null, errors: [] };
      }

      return parseNavYaml(this.modelValue || 'kind: nav\napiVersion: 1\nbar: []\nmenu: []\n');
    },

    barRows() {
      if (this.isCodeForm && this.renderedPreview?.bar) {
        return mergeEditableEntries(this.stockBar, buildNavListFromRendered(this.stockBar, this.renderedPreview.bar, [], []).bar);
      }

      return mergeEditableEntries(this.stockBar, this.parsed.bar);
    },

    menuRows() {
      if (this.isCodeForm && this.renderedPreview?.menu) {
        return mergeEditableEntries(this.stockMenu, buildNavListFromRendered([], [], this.stockMenu, this.renderedPreview.menu).menu, KEPT_MENU_IDS);
      }

      return mergeEditableEntries(this.stockMenu, this.parsed.menu, KEPT_MENU_IDS);
    },

    addExistingIds() {
      const list = this.addModalTarget === 'menu' ? this.menuRows : this.barRows;

      return list.map((r) => r.id);
    },
  },

  methods: {
    emitModel(nextBar, nextMenu) {
      const yaml = serializeNavYaml({
        apiVersion: 1,
        bar:        serializeEditableRows(nextBar),
        menu:       serializeEditableRows(nextMenu),
      });

      this.$emit('update:modelValue', yaml);
    },

    moveRow(section, index, delta) {
      if (this.isCodeForm) {
        return;
      }
      const list = section === 'menu' ? [...this.menuRows] : [...this.barRows];
      const nextIndex = index + delta;

      if (nextIndex < 0 || nextIndex >= list.length) {
        return;
      }
      const [moved] = list.splice(index, 1);

      list.splice(nextIndex, 0, moved);
      this.announcement = `Moved ${ moved.label } to position ${ nextIndex + 1 } of ${ list.length }.`;
      if (section === 'menu') {
        this.emitModel(this.barRows, list);
      } else {
        this.emitModel(list, this.menuRows);
      }
    },

    toggleHidden(section, id) {
      if (this.isCodeForm) {
        return;
      }
      if (section === 'menu' && KEPT_SET.has(id)) {
        return;
      }
      const update = (list) => list.map((r) => (r.id === id ? { ...r, hidden: !r.hidden } : r));

      if (section === 'menu') {
        this.emitModel(this.barRows, update(this.menuRows));
      } else {
        this.emitModel(update(this.barRows), this.menuRows);
      }
    },

    removeCustom(section, id) {
      if (this.isCodeForm) {
        return;
      }
      const filter = (list) => list.filter((r) => !(r.id === id && r.custom));

      if (section === 'menu') {
        this.emitModel(this.barRows, filter(this.menuRows));
      } else {
        this.emitModel(filter(this.barRows), this.menuRows);
      }
    },

    startRename(section, row) {
      if (this.isCodeForm || row.kept) {
        return;
      }
      this.renamingKey = `${ section }:${ row.id }`;
      this.renameDraft = row.label;
    },

    commitRename(section, row) {
      const next = String(this.renameDraft || '').trim();

      this.renamingKey = '';
      if (!next || next === row.label || row.kept) {
        return;
      }
      const update = (list) => list.map((r) => (r.id === row.id ? { ...r, label: next } : r));

      if (section === 'menu') {
        this.emitModel(this.barRows, update(this.menuRows));
      } else {
        this.emitModel(update(this.barRows), this.menuRows);
      }
    },

    cancelRename() {
      this.renamingKey = '';
      this.renameDraft = '';
    },

    onAddEntry(entry) {
      const section = this.addModalTarget || 'bar';
      const newRow = {
        id:           entry.id,
        label:        entry.label,
        defaultLabel: '',
        hidden:       false,
        kept:         false,
        custom:       true,
        to:           entry.to,
      };

      this.addModalTarget = '';
      if (section === 'menu') {
        this.emitModel(this.barRows, [...this.menuRows, newRow]);
      } else {
        this.emitModel([...this.barRows, newRow], this.menuRows);
      }
    },

    rowMetaText(row) {
      if (row.kept) {
        return 'Always in the menu, so you can always get back';
      }
      if (row.custom) {
        return row.to.startsWith('https://') ? `Opens ${ row.to } in a new tab` : `Goes to /${ row.to }`;
      }
      if (row.hidden) {
        return 'Hidden';
      }
      if (row.label !== row.defaultLabel) {
        return `Renamed from ${ row.defaultLabel }`;
      }

      return 'Workbench entry';
    },

    rowActions(section, row, index, total) {
      if (row.kept) {
        const opts = [];

        if (index < total - 1) {
          opts.push({ id: 'move-down', label: 'Move down' });
        }
        if (index > 0) {
          opts.push({ id: 'move-up', label: 'Move up' });
        }

        return opts;
      }
      const opts = [];

      if (row.custom) {
        opts.push({ id: 'remove', label: 'Remove' });
      } else {
        opts.push({ id: 'toggle-hidden', label: row.hidden ? 'Show' : 'Hide' });
      }
      opts.push({ id: 'rename', label: 'Rename' });
      if (index > 0) {
        opts.push({ id: 'move-up', label: 'Move up' });
      }
      if (index < total - 1) {
        opts.push({ id: 'move-down', label: 'Move down' });
      }

      return opts;
    },

    onRowPick(section, row, index, actionId) {
      if (actionId === 'toggle-hidden') {
        this.toggleHidden(section, row.id);
      } else if (actionId === 'remove') {
        this.removeCustom(section, row.id);
      } else if (actionId === 'rename') {
        this.startRename(section, row);
      } else if (actionId === 'move-up') {
        this.moveRow(section, index, -1);
      } else if (actionId === 'move-down') {
        this.moveRow(section, index, 1);
      }
    },

    convertCodeToList() {
      const model = buildNavListFromRendered(
        this.stockBar,
        this.renderedPreview?.bar || this.stockBar,
        this.stockMenu,
        this.renderedPreview?.menu || this.stockMenu,
      );

      this.convertDialog = false;
      this.$emit('update:modelValue', serializeNavYaml(model));
    },
  },
};
</script>

<template>
  <Stack
    gap="4"
    data-testid="dev-hook-nav-editor"
  >
    <UiStatusLine
      v-if="isCodeForm"
      state="info"
      data-testid="dev-hook-nav-code-notice"
    >
      Your bar and menu are written as code, so they are edited as code.
      <template #actions>
        <UiButton
          variant="secondary"
          small
          data-testid="dev-hook-nav-convert-btn"
          @click="convertDialog = true"
        >
          Edit as a list instead
        </UiButton>
      </template>
    </UiStatusLine>

    <UiStatusLine
      state="info"
      data-testid="dev-hook-nav-kept-notice"
    >
      Hooks, Live extension and Back to Rancher stay in the menu whatever the code returns.
    </UiStatusLine>

    <Grid
      cols="2"
      gap="4"
    >
      <Section
        title="The bar"
        boxed
        data-testid="dev-hook-nav-bar-section"
      >
        <template #meta>
          <UiText
            size="xs"
            tone="muted"
          >
            Your pages, at the top of every Workbench page
          </UiText>
        </template>

        <Stack gap="3">
          <UiList
            :reorderable="!isCodeForm"
            :announcement="announcement"
            label="The bar entries"
          >
            <UiListRow
              v-for="(row, idx) in barRows"
              :key="row.id"
              :muted="row.hidden"
              :reorderable="!isCodeForm"
              :can-move-up="idx > 0"
              :can-move-down="idx < barRows.length - 1"
              :move-up-label="`Move ${ row.label } up`"
              :move-down-label="`Move ${ row.label } down`"
              :data-testid="`dev-hook-nav-bar-row-${ row.id }`"
              @move-up="moveRow('bar', idx, -1)"
              @move-down="moveRow('bar', idx, 1)"
            >
              <template #title>
                <UiInput
                  v-if="renamingKey === `bar:${ row.id }`"
                  v-model="renameDraft"
                  variant="title"
                  aria-label="Entry name"
                  @keydown.enter.prevent="commitRename('bar', row)"
                  @keydown.escape.prevent="cancelRename"
                  @blur="commitRename('bar', row)"
                />
                <Row
                  v-else
                  gap="2"
                  align="center"
                >
                  <UiText weight="semibold">
                    {{ row.label }}
                  </UiText>
                  <UiBadge
                    v-if="row.hidden"
                    tone="idle"
                  >
                    Hidden
                  </UiBadge>
                </Row>
              </template>

              <template #meta>
                <UiText
                  size="xs"
                  tone="muted"
                >
                  {{ rowMetaText(row) }}
                </UiText>
              </template>

              <template
                v-if="!isCodeForm"
                #actions
              >
                <UiSplitButton
                  variant="secondary"
                  small
                  fit
                  :options="rowActions('bar', row, idx, barRows.length)"
                  :label="rowActions('bar', row, idx, barRows.length)[0]?.label || 'Hide'"
                  :testid="`dev-hook-nav-bar-action-${ row.id }`"
                  @pick="(id) => onRowPick('bar', row, idx, id)"
                >
                  {{ rowActions('bar', row, idx, barRows.length)[0]?.label || 'Hide' }}
                </UiSplitButton>
              </template>
            </UiListRow>
          </UiList>

          <UiButton
            v-if="!isCodeForm"
            variant="secondary"
            small
            data-testid="dev-hook-nav-add-bar"
            @click="addModalTarget = 'bar'"
          >
            Add an entry
          </UiButton>
        </Stack>
      </Section>

      <Section
        title="The Workbench menu"
        boxed
        data-testid="dev-hook-nav-menu-section"
      >
        <template #meta>
          <UiText
            size="xs"
            tone="muted"
          >
            What the workbench button opens
          </UiText>
        </template>

        <Stack gap="3">
          <UiList
            :reorderable="!isCodeForm"
            :announcement="announcement"
            label="The Workbench menu entries"
          >
            <UiListRow
              v-for="(row, idx) in menuRows"
              :key="row.id"
              :muted="row.hidden"
              :reorderable="!isCodeForm"
              :can-move-up="idx > 0"
              :can-move-down="idx < menuRows.length - 1"
              :move-up-label="`Move ${ row.label } up`"
              :move-down-label="`Move ${ row.label } down`"
              :data-testid="`dev-hook-nav-menu-row-${ row.id }`"
              @move-up="moveRow('menu', idx, -1)"
              @move-down="moveRow('menu', idx, 1)"
            >
              <template #title>
                <UiInput
                  v-if="renamingKey === `menu:${ row.id }`"
                  v-model="renameDraft"
                  variant="title"
                  aria-label="Entry name"
                  @keydown.enter.prevent="commitRename('menu', row)"
                  @keydown.escape.prevent="cancelRename"
                  @blur="commitRename('menu', row)"
                />
                <Row
                  v-else
                  gap="2"
                  align="center"
                >
                  <UiText weight="semibold">
                    {{ row.label }}
                  </UiText>
                  <UiBadge
                    v-if="row.hidden"
                    tone="idle"
                  >
                    Hidden
                  </UiBadge>
                </Row>
              </template>

              <template #meta>
                <UiText
                  size="xs"
                  tone="muted"
                >
                  {{ rowMetaText(row) }}
                </UiText>
              </template>

              <template
                v-if="!isCodeForm && rowActions('menu', row, idx, menuRows.length).length > 0"
                #actions
              >
                <UiSplitButton
                  variant="secondary"
                  small
                  fit
                  :options="rowActions('menu', row, idx, menuRows.length)"
                  :label="rowActions('menu', row, idx, menuRows.length)[0]?.label || 'Move down'"
                  :testid="`dev-hook-nav-menu-action-${ row.id }`"
                  @pick="(id) => onRowPick('menu', row, idx, id)"
                >
                  {{ rowActions('menu', row, idx, menuRows.length)[0]?.label || 'Move down' }}
                </UiSplitButton>
              </template>
            </UiListRow>
          </UiList>

          <UiButton
            v-if="!isCodeForm"
            variant="secondary"
            small
            data-testid="dev-hook-nav-add-menu"
            @click="addModalTarget = 'menu'"
          >
            Add an entry
          </UiButton>
        </Stack>
      </Section>
    </Grid>

    <HookNavAddModal
      v-if="addModalTarget"
      :section="addModalTarget"
      :existing-ids="addExistingIds"
      @close="addModalTarget = ''"
      @add="onAddEntry"
    />

    <UiDialog
      v-if="convertDialog"
      title="Edit your bar and menu as a list?"
      message="Replaces your code with the list it draws now. Anything it decides, such as entries shown only on a phone, is dropped."
      confirm-label="Replace with a list"
      @confirm="convertCodeToList"
      @cancel="convertDialog = false"
    />
  </Stack>
</template>
