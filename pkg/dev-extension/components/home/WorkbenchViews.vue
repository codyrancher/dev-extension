<script>
/**
 * The Workbench's views (workbench-views.mjs, 2026-12-01): a filter in GitHub's project syntax over every tab and
 * count, and the person's saved ones. A "Views" button opens them - all your work, each saved view (its filter under
 * its name), saving what is typed, and bringing in a GitHub project view by its link - and the field beside it is the
 * filter itself, applied as it is typed. With one in use the button says which, in the accent color, and × clears it.
 * The widget keeps the choice (NextUpWidget: preferences); this only asks for it.
 *
 * 2026-12-02 (the person: the three filters together did not work well): the field fills the filter's line, so a
 * typed filter can be read whole; its own × lets go of everything (the view too), and emptying it does the same; the
 * button names the view in use, or says Views, and whether it was changed is said on the line under the filters
 * (NextUpWidget), with its Save and Revert there.
 */
import {
  Box, Divider, Row, Spacer, Stack, UiButton, UiIcon, UiIconButton, UiInput, UiMenuItem, UiPopover, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';

/** How long typing rests before the filter is applied: each letter re-reading every card would stutter. */
const TYPE_REST_MS = 300;

export default {
  name: 'WorkbenchViews',

  components: {
    Box, Divider, Row, Spacer, Stack, UiButton, UiIcon, UiIconButton, UiInput, UiMenuItem, UiPopover, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** The filter in use (GitHub's project syntax), '' for none. */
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
  },

  emits: ['search', 'choose', 'save', 'remove', 'import'],

  data() {
    return {
      draft: this.search, open: false, naming: false, name: '', bringing: false, link: '',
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
    /** Whether what is typed differs from the saved view in use. */
    edited() {
      return !!this.active && this.search.trim() !== String(this.active.filter || '').trim();
    },
    /** The button's words: the view in use, else "Views". */
    label() {
      return this.active ? this.active.name : 'Views';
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
    /** A choice made elsewhere (a view picked, the filter cleared) shows in the field. */
    search(now) {
      if (now !== this.draft) {
        this.draft = now;
      }
    },
  },

  beforeUnmount() {
    clearTimeout(this.typing);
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
    },
    /** Typed: applied once typing rests, or at once on Enter; emptied (its × or by hand): everything let go of at once. */
    typed(text) {
      this.draft = text;
      clearTimeout(this.typing);
      if (!String(text || '').trim()) {
        this.clear();

        return;
      }
      this.typing = setTimeout(() => this.apply(), TYPE_REST_MS);
    },
    apply() {
      clearTimeout(this.typing);
      if (this.draft !== this.search) {
        this.$emit('search', this.draft);
      }
    },
    clear() {
      clearTimeout(this.typing);
      this.draft = '';
      if (this.search || this.viewId) {
        this.$emit('choose', '');
      }
    },
    choose(id) {
      this.$emit('choose', id);
      this.close();
    },
    /** Save what is typed under a name: the view in use's name to update it, else a new one. */
    startSaving() {
      this.apply();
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
    /** From the line under the filters (NextUpWidget's "Save as a view"): the panel opened on its name. */
    saveFromLine() {
      this.open = true;
      this.bringing = false;
      this.startSaving();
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
  <Row
    gap="1"
    align="center"
    data-testid="workbench-views"
  >
    <UiButton
      ref="button"
      :variant="active || search ? 'secondary' : 'tertiary'"
      size="small"
      right-icon="chevron-down"
      :aria-expanded="open ? 'true' : 'false'"
      aria-haspopup="true"
      data-testid="workbench-views-button"
      @click="toggle"
    >
      {{ label }}
    </UiButton>
    <!-- The filter: as wide as the line leaves it, so a view's whole filter can be read; its × lets go of it all. -->
    <Box
      fill
      min-width="0"
    >
      <UiInput
        :model-value="draft"
        type="search"
        icon="icon-search"
        clearable
        placeholder="Filter: label:area/fleet repo:rancher/dashboard -status:Done"
        aria-label="Filter the Workbench, as a GitHub project view does"
        data-testid="workbench-views-search"
        @update:model-value="typed"
        @keydown.enter="apply"
      />
    </Box>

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
              icon="icon-trash"
              size="sm"
              :aria-label="`Remove the view ${ v.name }`"
              :data-testid="`workbench-view-remove-${ v.id }`"
              @click="$emit('remove', v.id)"
            />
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
  </Row>
</template>
