<script>
/**
 * Edit actions (the person, 2026-12-01): one place to change what an action button offers. At the top, the actions
 * on this button in menu order, beside the editor (or, with nothing being edited, the placeholders this place
 * fills); below, every action in Workbench, to edit, clone or add here. Save keeps it for every place of this kind
 * from then on. The draft and the lists are edit-actions.mjs's; nothing is kept until Save.
 */
import {
  Box, Grid, Row, Stack, Spacer, UiBadge, UiButton, UiChip, UiCode, UiField, UiHeading, UiIconButton, UiInput, UiList,
  UiListRow, UiModal, UiText, UiTextarea,
} from '../../ui';
import { actionsDoc, saveActions } from '../../actions-store';
import { ACTION_CONTEXTS, ACTION_KIND_LABELS } from '../../action-registry.mjs';
import {
  editDraft, draftDoc, draftRows, libraryRows, moveIn, removeFrom, addTo, cloneIn, editIn, resetIn, chipsOf, insertToken,
  editorOf,
} from '../../edit-actions.mjs';

export default {
  name: 'EditActionsModal',

  components: {
    Box, Grid, Row, Stack, Spacer, UiBadge, UiButton, UiChip, UiCode, UiField, UiHeading, UiIconButton, UiInput, UiList, UiListRow, UiModal, UiText, UiTextarea,
  },

  props: {
    /** The context whose button this edits (action-registry.mjs). */
    context: {
      type:     String,
      required: true,
    },
    /** The placeholders' values here, for the chips and the preview. */
    vars: {
      type:    Object,
      default: () => ({}),
    },
    /** The place's own pick for the face, first. */
    prefer: {
      type:    Array,
      default: () => [],
    },
    /** An action to open in the editor (a middle click on it). */
    initial: {
      type:    String,
      default: '',
    },
  },

  emits: ['close'],

  data() {
    return {
      draft:   editDraft(actionsDoc(), this.context),
      editing: '',
      field:   'body',
      carets:  { label: -1, body: -1 },
      query:   '',
      saving:  false,
      error:   '',
      KINDS:   ['prompt', 'script'].map((id) => ({ id, label: ACTION_KIND_LABELS[id] })),
    };
  },

  computed: {
    ctx() {
      return ACTION_CONTEXTS[this.context] || { name: '', scope: '' };
    },

    rows() {
      return draftRows(this.draft, this.vars, this.prefer);
    },

    library() {
      return libraryRows(this.draft, this.query);
    },

    editor() {
      return this.editing ? editorOf(this.draft, this.editing, this.vars) : null;
    },

    chips() {
      return chipsOf(this.context, this.vars);
    },

    /** Where a chip's click puts its placeholder, in the editor's words. */
    fieldName() {
      return this.field === 'label' ? 'label' : (this.editor?.kind === 'script' ? 'script' : 'prompt');
    },
  },

  mounted() {
    if (this.initial) {
      this.edit(this.initial);
    }
  },

  methods: {
    edit(id) {
      this.editing = id;
      this.field = this.editorOf(id)?.builtin ? 'label' : 'body';
      this.carets = { label: -1, body: -1 };
    },

    editorOf(id) {
      return editorOf(this.draft, id, this.vars);
    },

    move(i, by) {
      this.draft = moveIn(this.draft, i, by);
    },

    remove(id) {
      this.draft = removeFrom(this.draft, id);
      if (this.editing === id) {
        this.editing = '';
      }
    },

    add(id) {
      this.draft = addTo(this.draft, id);
    },

    clone(id) {
      const { draft, id: copy } = cloneIn(this.draft, id);

      this.draft = draft;
      if (copy) {
        this.edit(copy);
      }
    },

    change(patch) {
      this.draft = editIn(this.draft, this.editing, patch);
    },

    reset() {
      this.draft = resetIn(this.draft, this.editing);
    },

    /** Where the caret was in a field as it lost focus, so a chip's placeholder goes there rather than at the end. */
    keepCaret(field, event) {
      const at = event?.target?.selectionStart;

      this.carets = { ...this.carets, [field]: typeof at === 'number' ? at : -1 };
    },

    insert(name) {
      if (!this.editor) {
        return;
      }
      const field = this.editor.builtin ? 'label' : this.field;
      const put = insertToken(this.editor[field], name, this.carets[field]);

      this.change({ [field]: put.text });
      this.carets = { ...this.carets, [field]: put.at };
    },

    async save() {
      if (this.saving) {
        return;
      }
      this.saving = true;
      this.error = '';
      try {
        await saveActions(draftDoc(this.draft));
        this.$emit('close');
      } catch (e) {
        this.error = `Not saved: ${ e?.message || e }`;
      } finally {
        this.saving = false;
      }
    },
  },
};
</script>

<template>
  <UiModal
    title="Edit actions"
    :subtitle="ctx.name"
    size="large"
    padded
    testid="edit-actions"
    @close="$emit('close')"
  >
    <Stack gap="5">
      <UiText
        size="sm"
        tone="muted"
      >
        The actions this button offers here. Its face is the one most likely now, and its menu shows every action below that can run now, in this order.
      </UiText>
      <Grid
        cols="2"
        gap="5"
        align="start"
      >
        <Stack gap="3">
          <Row
            gap="2"
            align="baseline"
            wrap
          >
            <UiHeading :level="3">
              On this button
            </UiHeading>
            <UiText
              size="sm"
              tone="muted"
            >
              in menu order; the face is picked from the context
            </UiText>
          </Row>
          <UiList
            v-if="rows.length"
            boxed
            label="On this button"
            data-testid="edit-actions-selected"
          >
            <UiListRow
              v-for="(row, i) in rows"
              :key="row.id"
              :aria-current="editing === row.id ? 'true' : undefined"
              :data-action="row.id"
            >
              <template #lead>
                <Stack gap="0">
                  <UiIconButton
                    icon="icon-chevron-up"
                    size="sm"
                    :aria-label="`Move ${ row.label } up`"
                    :disabled="row.first"
                    @click="move(i, -1)"
                  />
                  <UiIconButton
                    icon="icon-chevron-down"
                    size="sm"
                    :aria-label="`Move ${ row.label } down`"
                    :disabled="row.last"
                    @click="move(i, 1)"
                  />
                </Stack>
              </template>
              <template #title>
                <UiText>
                  {{ row.label }}
                </UiText>
              </template>
              <template #meta>
                <UiText
                  size="xs"
                  tone="muted"
                >
                  {{ row.note }}
                </UiText>
              </template>
              <template #actions>
                <Row
                  gap="2"
                  align="center"
                >
                  <UiText
                    v-if="row.isFace"
                    size="xs"
                    tone="accent"
                    nowrap
                  >
                    face now
                  </UiText>
                  <UiBadge size="xs">
                    {{ row.kindLabel }}
                  </UiBadge>
                  <UiButton
                    size="xs"
                    variant="secondary"
                    :aria-label="`Edit ${ row.label }`"
                    @click="edit(row.id)"
                  >
                    Edit
                  </UiButton>
                  <UiButton
                    size="xs"
                    variant="tertiary"
                    :aria-label="`Remove ${ row.label }`"
                    @click="remove(row.id)"
                  >
                    Remove
                  </UiButton>
                </Row>
              </template>
            </UiListRow>
          </UiList>
          <UiText
            v-else
            size="sm"
            tone="muted"
          >
            Nothing on this button. Add an action from the list below.
          </UiText>
        </Stack>

        <Box
          pad="4"
          bordered
          radius="card"
          tone="sunk"
        >
          <Stack
            v-if="editor"
            gap="3"
            data-testid="edit-actions-editor"
          >
            <Row
              gap="2"
              align="baseline"
              wrap
            >
              <UiHeading :level="3">
                Edit action
              </UiHeading>
              <UiText
                size="sm"
                tone="muted"
              >
                {{ editor.scope }}
              </UiText>
            </Row>
            <UiField label="Label">
              <UiInput
                :model-value="editor.label"
                aria-label="Label"
                @update:model-value="change({ label: $event })"
                @focusin="field = 'label'"
                @focusout="keepCaret('label', $event)"
              />
            </UiField>
            <template v-if="!editor.builtin">
              <Row
                gap="2"
                align="center"
                role="group"
                aria-label="Runs"
              >
                <UiText
                  size="sm"
                  tone="muted"
                >
                  Runs
                </UiText>
                <UiChip
                  v-for="k in KINDS"
                  :key="k.id"
                  :selected="editor.kind === k.id"
                  :aria-pressed="editor.kind === k.id ? 'true' : 'false'"
                  @click="change({ kind: k.id })"
                >
                  {{ k.label }}
                </UiChip>
              </Row>
              <UiField :label="editor.bodyLabel">
                <UiTextarea
                  :model-value="editor.body"
                  :aria-label="editor.bodyLabel"
                  :rows="6"
                  mono
                  :spellcheck="false"
                  @update:model-value="change({ body: $event })"
                  @focusin="field = 'body'"
                  @focusout="keepCaret('body', $event)"
                />
              </UiField>
            </template>
            <Box
              v-else
              pad="3"
              bordered
              radius="card"
              tone="surface"
            >
              <Stack gap="1">
                <UiText
                  size="sm"
                  tone="muted"
                >
                  Runs
                </UiText>
                <UiText weight="bold">
                  Built in
                </UiText>
                <UiText size="sm">
                  {{ editor.does }} What it does is part of Workbench; the label is yours to change.
                </UiText>
              </Stack>
            </Box>
            <Stack gap="2">
              <UiText
                size="sm"
                tone="muted"
              >
                Placeholders here · a click puts one in the {{ fieldName }}
              </UiText>
              <Row
                gap="2"
                wrap
              >
                <UiChip
                  v-for="c in chips"
                  :key="c.name"
                  size="xs"
                  :title="c.about"
                  :data-placeholder="c.name"
                  @click="insert(c.name)"
                >
                  <UiText
                    mono
                    size="xs"
                    tone="accent"
                  >
                    {{ c.token }}
                  </UiText>
                  <UiText
                    v-if="c.value"
                    size="xs"
                    tone="muted"
                  >
                    {{ c.value }}
                  </UiText>
                </UiChip>
              </Row>
            </Stack>
            <UiText
              v-if="editor.missing"
              size="sm"
              tone="attention"
              role="status"
            >
              {{ editor.missing }}
            </UiText>
            <Box
              pad="3"
              bordered
              radius="card"
              tone="surface"
            >
              <Stack gap="2">
                <UiText
                  size="xs"
                  tone="muted"
                  uppercase
                >
                  Preview here
                </UiText>
                <UiText weight="bold">
                  {{ editor.previewLabel }}
                </UiText>
                <UiCode
                  v-if="editor.previewBody && !editor.builtin"
                  block
                  wrap
                  max-height="220px"
                >
                  {{ editor.previewBody }}
                </UiCode>
              </Stack>
            </Box>
            <Row
              gap="2"
              justify="end"
              wrap
            >
              <UiButton
                v-if="editor.canReset"
                size="small"
                variant="secondary"
                @click="reset"
              >
                Reset to shipped
              </UiButton>
              <UiButton
                v-if="editor.shipped"
                size="small"
                variant="secondary"
                @click="clone(editor.id)"
              >
                Clone
              </UiButton>
              <UiButton
                size="small"
                variant="secondary"
                @click="editing = ''"
              >
                Done
              </UiButton>
            </Row>
          </Stack>
          <Stack
            v-else
            gap="3"
            data-testid="edit-actions-placeholders"
          >
            <UiHeading :level="3">
              Placeholders here
            </UiHeading>
            <UiText
              size="sm"
              tone="muted"
            >
              Labels, prompts and scripts can use these. An action can go on this button only when everything it uses is here.
            </UiText>
            <Row
              gap="2"
              wrap
            >
              <UiChip
                v-for="c in chips"
                :key="c.name"
                size="xs"
                :title="c.about"
              >
                <UiText
                  mono
                  size="xs"
                  tone="accent"
                >
                  {{ c.token }}
                </UiText>
                <UiText
                  v-if="c.value"
                  size="xs"
                  tone="muted"
                >
                  {{ c.value }}
                </UiText>
              </UiChip>
            </Row>
          </Stack>
        </Box>
      </Grid>

      <Stack gap="3">
        <Row
          gap="3"
          align="center"
          wrap
        >
          <UiHeading :level="3">
            All actions
          </UiHeading>
          <UiText
            size="sm"
            tone="muted"
          >
            from everywhere in Workbench
          </UiText>
          <Spacer />
          <Box min-width="260px">
            <UiInput
              v-model="query"
              type="search"
              icon="icon-search"
              aria-label="Search actions"
              placeholder="Search by name, skill, prompt or place"
            />
          </Box>
        </Row>
        <UiList
          v-if="library.length"
          boxed
          label="All actions"
          data-testid="edit-actions-library"
        >
          <UiListRow
            v-for="a in library"
            :key="a.id"
            :data-action="a.id"
          >
            <template #title>
              <UiText mono>
                {{ a.label }}
              </UiText>
            </template>
            <template #meta>
              <UiText
                size="xs"
                tone="muted"
              >
                {{ a.where }}
              </UiText>
            </template>
            <template #actions>
              <Row
                gap="2"
                align="center"
                wrap
              >
                <UiText
                  v-if="a.reason"
                  size="xs"
                  tone="attention"
                >
                  {{ a.reason }}
                </UiText>
                <UiBadge size="xs">
                  {{ a.kindLabel }}
                </UiBadge>
                <UiButton
                  size="xs"
                  variant="secondary"
                  :aria-label="`Edit ${ a.label }`"
                  @click="edit(a.id)"
                >
                  Edit
                </UiButton>
                <UiButton
                  size="xs"
                  variant="secondary"
                  :aria-label="`Clone ${ a.label }`"
                  @click="clone(a.id)"
                >
                  Clone
                </UiButton>
                <UiButton
                  size="xs"
                  :variant="a.canAdd ? 'primary' : 'secondary'"
                  :disabled="!a.canAdd"
                  :aria-label="a.added ? `${ a.label } is on this button` : `Add ${ a.label }`"
                  @click="add(a.id)"
                >
                  {{ a.added ? 'Added' : 'Add' }}
                </UiButton>
              </Row>
            </template>
          </UiListRow>
        </UiList>
        <UiText
          v-else
          size="sm"
          tone="muted"
        >
          No action matches.
        </UiText>
      </Stack>
    </Stack>

    <template #footer>
      <Row
        gap="3"
        align="center"
        wrap
      >
        <UiText
          size="sm"
          :tone="error ? 'error' : 'muted'"
          :role="error ? 'alert' : undefined"
        >
          {{ error || `Saved for ${ ctx.scope }, from now on.` }}
        </UiText>
        <Spacer />
        <UiButton
          variant="secondary"
          @click="$emit('close')"
        >
          Cancel
        </UiButton>
        <UiButton
          variant="primary"
          :busy="saving"
          data-testid="edit-actions-save"
          @click="save"
        >
          Save
        </UiButton>
      </Row>
    </template>
  </UiModal>
</template>
