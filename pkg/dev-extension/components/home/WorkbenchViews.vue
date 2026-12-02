<script>
/**
 * The Workbench's views (workbench-views.mjs, 2026-12-01): a filter in GitHub's project syntax over every tab and
 * count, and the person's saved ones. A "Views" button opens them - all your work, each saved view (its filter under
 * its name), saving the filter in use, and bringing in a GitHub project view by its link. With one in use the button
 * says which. The widget keeps the choice (NextUpWidget: preferences); this only asks for it.
 *
 * 2026-12-02 (the person: the three filters together did not work well): the field is a component of its own
 * (WorkbenchFilterField), so the filter's line can put this button with the pickers and the field where the width says;
 * whether the view was changed is said on the line under the filters (NextUpWidget), with its Save and Revert there.
 */
import {
  Box, Divider, Row, Spacer, Stack, UiButton, UiIcon, UiIconButton, UiInput, UiMenuItem, UiPopover, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import { viewDiff } from '../../workbench-views.mjs';

export default {
  name: 'WorkbenchViews',

  components: {
    Box, Divider, Row, Spacer, Stack, UiButton, UiIcon, UiIconButton, UiInput, UiMenuItem, UiPopover, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** The filter in use (GitHub's project syntax), '' for none: what Save keeps. */
    search: {
      type:    String,
      default: '',
    },
    /** The saved view in use, by id, '' for none. */
    viewId: {
      type:    String,
      default: '',
    },
    /** The saved views by id: `{ name, filter, project?, source? }`. */
    views: {
      type:    Object,
      default: () => ({}),
    },
    /** A project view being brought in, and why the last one could not be. */
    importing: {
      type:    Boolean,
      default: false,
    },
    importError: {
      type:    String,
      default: '',
    },
    /** The button's size: medium beside the filter field in a toolbar. */
    size: {
      type:    String,
      default: 'medium',
    },
  },

  emits: ['choose', 'save', 'remove', 'import'],

  data() {
    return {
      open: false, naming: false, name: '', bringing: false, link: '', removing: '',
    };
  },

  computed: {
    /** The saved views, by name. */
    list() {
      return Object.entries(this.views || {}).map(([id, v]) => ({ id, ...v })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    },
    active() {
      return this.views?.[this.viewId] || null;
    },
    /** Whether the filter in use differs from the saved view in use, term by term as the line says it (viewDiff). */
    edited() {
      if (!this.active) {
        return false;
      }
      const { added, removed } = viewDiff(this.active.filter || '', this.search);

      return added.length + removed.length > 0;
    },
    /** The button's words: the view in use, named as one (a view's name can be a product's: Fleet), else "Views". */
    label() {
      return this.active ? `View: ${ this.active.name }${ this.edited ? ' (changed)' : '' }` : 'Views';
    },
    /** On a phone, where the three buttons share one line: the view's name alone (the checkmark says one is in use). */
    shortLabel() {
      return this.active ? `${ this.active.name }${ this.edited ? '*' : '' }` : 'Views';
    },
    /** What the panel's save offers: nothing to save, the view in use to update, or a new view. */
    draft() {
      return this.search;
    },
  },

  watch: {
    /** A project view brought in: the panel closes on it, now in use. */
    importing(now, was) {
      if (was && !now && !this.importError) {
        this.bringing = false;
        this.close();
      }
    },
  },

  methods: {
    anchorEl() {
      return this.$refs.button?.$el || this.$refs.button || null;
    },
    toggle() {
      this.open = !this.open;
      this.naming = false;
      this.bringing = false;
    },
    close() {
      this.open = false;
      this.removing = '';
    },
    /** A view's trash asks first: its row says so, with Remove and Keep (the review, round 2: it deleted at once). */
    remove(id) {
      this.removing = '';
      this.$emit('remove', id);
    },
    choose(id) {
      this.$emit('choose', id);
      this.close();
    },
    /** Save the filter in use under a name: the view in use's name to update it, else a new one. */
    startSaving() {
      this.name = this.edited ? this.active.name : '';
      this.naming = true;
      this.$nextTick(() => this.$refs.name?.$el?.querySelector?.('input')?.focus());
    },
    save() {
      const name = this.name.trim();

      if (!name || !this.draft.trim()) {
        return;
      }
      this.$emit('save', { name, filter: this.draft.trim() });
      this.naming = false;
      this.close();
    },
    /** From the line under the filters (NextUpWidget's "Save as a view", "Save as new…"): the panel opened on its name. */
    saveFromLine(asNew = false) {
      this.open = true;
      this.bringing = false;
      this.startSaving();
      if (asNew) {
        this.name = '';
      }
    },
    startBringing() {
      this.bringing = true;
      this.link = '';
      this.$nextTick(() => this.$refs.link?.$el?.querySelector?.('input')?.focus());
    },
    bring() {
      if (this.link.trim()) {
        this.$emit('import', this.link.trim());
      }
    },
  },
};
</script>

<template>
  <Box data-testid="workbench-views">
    <UiButton
      ref="button"
      variant="secondary"
      :left-icon="active ? 'checkmark' : ''"
      :size="size"
      right-icon="chevron-down"
      :aria-expanded="open ? 'true' : 'false'"
      aria-haspopup="true"
      :aria-label="label"
      data-testid="workbench-views-button"
      @click="toggle"
    >
      {{ narrow ? shortLabel : label }}
    </UiButton>

    <!-- The saved views, saving what is typed, and bringing in a GitHub project view. -->
    <UiPopover
      :open="open"
      :anchor="anchorEl()"
      :sheet="narrow"
      :width="narrow ? '' : '360px'"
      aria-label="Views"
      @close="close"
    >
      <Box
        :pad="narrow ? 4 : 2"
        :max-height="narrow ? '70vh' : 'min(520px, 64vh)'"
        scroll="y"
        data-testid="workbench-views-panel"
      >
        <Stack gap="1">
          <UiMenuItem
            :selected="!viewId && !search"
            data-testid="workbench-views-none"
            @click="choose('')"
          >
            <Box
              min-width="16px"
              :shrink="false"
            >
              <UiIcon
                v-if="!viewId && !search"
                name="icon-checkmark"
                size="sm"
                tone="accent"
              />
            </Box>
            <UiText size="xs">
              All your work
            </UiText>
          </UiMenuItem>
          <Divider v-if="list.length" />
          <!-- A view, and its trash in a column of its own: the filter under its name is cut short before it. -->
          <Row
            v-for="v in list"
            :key="v.id"
            gap="1"
            align="center"
          >
            <Box
              fill
              min-width="0"
            >
              <UiMenuItem
                :selected="v.id === viewId"
                :data-testid="`workbench-view-${ v.id }`"
                @click="choose(v.id)"
              >
                <Box
                  min-width="16px"
                  :shrink="false"
                >
                  <UiIcon
                    v-if="v.id === viewId"
                    name="icon-checkmark"
                    size="sm"
                    tone="accent"
                  />
                </Box>
                <Box
                  fill
                  min-width="0"
                >
                  <Stack gap="1">
                    <UiText
                      size="xs"
                      weight="semibold"
                    >
                      {{ v.name }}
                    </UiText>
                    <UiText
                      size="xs"
                      tone="muted"
                      truncate
                    >
                      {{ v.project?.title ? `${ v.project.title } · ` : '' }}{{ v.filter || 'everything' }}
                    </UiText>
                  </Stack>
                </Box>
              </UiMenuItem>
            </Box>
            <UiIconButton
              v-if="removing !== v.id"
              icon="icon-trash"
              size="sm"
              :aria-label="`Remove the view ${ v.name }`"
              :data-testid="`workbench-view-remove-${ v.id }`"
              @click="removing = v.id"
            />
            <Row
              v-else
              gap="1"
              role="group"
              :aria-label="`Remove the view ${ v.name }?`"
            >
              <UiButton
                variant="danger"
                size="xs"
                :data-testid="`workbench-view-remove-yes-${ v.id }`"
                @click="remove(v.id)"
              >
                Remove
              </UiButton>
              <UiButton
                variant="tertiary"
                size="xs"
                :data-testid="`workbench-view-remove-no-${ v.id }`"
                @click="removing = ''"
              >
                Keep
              </UiButton>
            </Row>
          </Row>
          <Divider />

          <!-- Save what is typed: a name, then Save (the view in use's name updates it). -->
          <UiMenuItem
            v-if="!naming"
            :disabled="!draft.trim()"
            data-testid="workbench-views-save"
            @click="startSaving"
          >
            <Box
              min-width="16px"
              :shrink="false"
            >
              <UiIcon
                name="icon-plus"
                size="sm"
              />
            </Box>
            <UiText size="xs">
              {{ edited ? `Update “${ active.name }” or save as new…` : 'Save this filter as a view…' }}
            </UiText>
          </UiMenuItem>
          <Box
            v-else
            pad="2"
          >
            <Row
              gap="1"
              align="center"
            >
              <Box fill>
                <UiInput
                  ref="name"
                  v-model="name"
                  placeholder="Its name, e.g. Fleet"
                  aria-label="The view's name"
                  data-testid="workbench-views-name"
                  @keydown.enter="save"
                />
              </Box>
              <UiButton
                variant="primary"
                size="small"
                :disabled="!name.trim()"
                data-testid="workbench-views-name-save"
                @click="save"
              >
                Save
              </UiButton>
            </Row>
          </Box>

          <!-- Bring in a GitHub project view: its link, read as the person (dev-api GET /github/project-view). -->
          <UiMenuItem
            v-if="!bringing"
            data-testid="workbench-views-import"
            @click="startBringing"
          >
            <Box
              min-width="16px"
              :shrink="false"
            >
              <UiIcon
                name="icon-github"
                size="sm"
              />
            </Box>
            <UiText size="xs">
              Bring in a GitHub project view…
            </UiText>
          </UiMenuItem>
          <Box
            v-else
            pad="2"
          >
            <Stack gap="1">
              <Row
                gap="1"
                align="center"
              >
                <Box fill>
                  <UiInput
                    ref="link"
                    v-model="link"
                    placeholder="https://github.com/orgs/rancher/projects/57/views/41"
                    aria-label="The project view's link"
                    data-testid="workbench-views-link"
                    @keydown.enter="bring"
                  />
                </Box>
                <UiButton
                  variant="primary"
                  size="small"
                  :disabled="!link.trim() || importing"
                  data-testid="workbench-views-link-bring"
                  @click="bring"
                >
                  {{ importing ? 'Reading…' : 'Bring in' }}
                </UiButton>
              </Row>
              <UiText
                v-if="importError"
                size="xs"
                tone="error"
                role="alert"
              >
                {{ importError }}
              </UiText>
              <UiText
                v-else
                size="xs"
                tone="muted"
              >
                Its name and filter are saved as a view; its board is the one status: reads.
              </UiText>
            </Stack>
          </Box>
          <Spacer />
        </Stack>
      </Box>
    </UiPopover>
  </Box>
</template>
