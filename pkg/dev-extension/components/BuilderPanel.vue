<script>
import LabeledSelect from '@shell/components/form/LabeledSelect';
import { LabeledInput } from '@components/Form/LabeledInput';
import YamlEditor from '@shell/components/YamlEditor';
import FieldPicker from './FieldPicker';
import {
  Box, Card, Divider, DockPanel, Row, Section, Stack, UiBanner, UiButton, UiChip, UiIcon, UiText,
} from '../ui';
import {
  APP, APP_INSTANCE, APP_QUERY, BLANK_CLUSTER, CREATE_ROUTE, DETAIL_ROUTE, PRODUCT_NAME
} from '../config/types';
import {
  builder, groupedTemplates, removeTemplate, clearStaged, danglingReferences, MIN_WIDTH
} from '../builder/state';
import { closeBuilder, resizeBuilder } from '../builder/overlay';

/**
 * Build an app out of resources you are already looking at.
 *
 * The drawer stays open across pages, so the flow is: pick an app (or make one), walk around
 * Rancher, use "Add to Application" wherever you see something that belongs, fix up what got
 * collected, and Save once.
 *
 * Nothing here writes to the cluster until Save. That is the point - a half-built App object left
 * behind by somebody who wandered off is worse than no App at all, and staging is what makes
 * editing the YAML before it exists possible.
 */
export default {
  name: 'BuilderPanel',

  components: {
    Box, Card, Divider, DockPanel, FieldPicker, LabeledInput, LabeledSelect, Row, Section, Stack, UiBanner, UiButton, UiChip, UiIcon, UiText, YamlEditor,
  },

  data() {
    return {
      builder,
      apps:      [],
      // Distinguishes "no apps exist" from "the list never arrived" - see loadApps.
      appsLoaded: false,
      expanded:  null,
      // Which half of an expanded card is showing: the fields, or the raw YAML.
      // 'fields' | 'yaml'
      view:      'fields',
      creating:  false,
      newName:   '',
      saving:    false,
      error:     '',
      // The app the last Save went into, so the banner can offer somewhere to go next.
      saved:     null,
      /** The Save button says it is done for two seconds after a save. */
      savedJustNow: false,
      drag:      null,
      // A restored selection that no longer exists, kept so the banner can say which one.
      gone:      '',
      // Whether Clear has been pressed once and is waiting to be meant.
      confirmClear: false,
      confirmTimer: null,
      // The card being flashed to answer a re-add, and the timer that stops it.
      flashing:   '',
      flashTimer: null,
    };
  },

  async mounted() {
    await this.loadApps();

    // The selection comes back from localStorage, and the app it names may have been deleted
    // since. Restoring it anyway left the drawer reading "Building X" with Save enabled, and
    // pressing Save answered with a raw apiserver error - for doing nothing wrong. Checked
    // here rather than in restore(), because only the loaded list knows what exists.
    if (this.builder.app && this.appsLoaded && !this.selectedApp) {
      this.gone = this.builder.app;
      this.builder.app = '';
    }
  },

  beforeUnmount() {
    clearTimeout(this.confirmTimer);
    clearTimeout(this.flashTimer);
  },

  watch: {
    // Picking or creating an app is what resolves the "no longer exists" banner.
    'builder.app'(app) {
      if (app) {
        this.gone = '';
      }
    },

    /**
     * The check in mounted() covers a selection restored from storage; this covers the app
     * being deleted while the drawer is open. Watched rather than checked once, because the
     * name does not change when somebody deletes the app - the loaded list behind it does.
     */
    selectedApp(app) {
      if (!app && this.builder.app && this.appsLoaded) {
        this.gone = this.builder.app;
        this.builder.app = '';
      }
    },

    /**
     * A re-add stages nothing, so without this it is a click that visibly does nothing. The
     * state records which card already answers for the resource; this scrolls to it and
     * pulses it.
     */
    'builder.flash'(flash) {
      if (!flash?.name) {
        return;
      }

      this.flashing = flash.name;
      this.$nextTick(() => {
        this.$el.querySelector(`[data-template="${ CSS.escape(flash.name) }"]`)
          ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });

      clearTimeout(this.flashTimer);
      this.flashTimer = setTimeout(() => {
        this.flashing = '';
        this.builder.flash = null;
      }, 1600);
    },
  },

  computed: {
    groups() {
      return groupedTemplates();
    },

    /**
     * References each card makes that nothing staged satisfies, by template name.
     *
     * Computed over all of them at once so the YAML is parsed when something changes rather
     * than on every render of every card.
     */
    danglingByName() {
      const out = {};

      this.builder.templates.forEach((template) => {
        out[template.name] = danglingReferences(template);
      });

      return out;
    },

    appOptions() {
      return this.apps.map((app) => ({ label: app.metadata.name, value: app.metadata.name }));
    },

    /** The app being built, once it exists in the cluster. Null while a new one is being named. */
    selectedApp() {
      return this.apps.find((app) => app.metadata?.name === this.builder.app) || null;
    },

    canSave() {
      // The loaded app, not just a remembered name: Save dispatches a write to it, and a name
      // with nothing behind it turns Save into an apiserver error.
      return !!this.selectedApp && this.builder.templates.length > 0 && !this.saving;
    },
  },

  methods: {
    async loadApps() {
      try {
        this.apps = await this.$store.dispatch('management/findAll', { type: APP });
        this.appsLoaded = true;
      } catch {
        // A load that failed says nothing about what exists, so neither the stale-selection
        // check in mounted() nor the selectedApp watcher may treat it as "no apps".
        this.apps = [];
        this.appsLoaded = false;
      }
    },

    close() {
      closeBuilder();
    },

    toggle(name) {
      this.expanded = this.expanded === name ? null : name;
    },

    dismissNotice(skipped) {
      this.builder.notices = this.builder.notices.filter((notice) => notice.skipped !== skipped);
    },

    remove(name) {
      removeTemplate(name);

      if (this.expanded === name) {
        this.expanded = null;
      }
    },

    // Wrapped rather than bound straight from the import: the template only reaches what is on
    // the instance, and `@click="clearStaged"` silently did nothing.
    //
    // Two presses, because what it throws away can be twenty minutes of walking around
    // Rancher and there is no undo. The first press only changes the button into a question;
    // ignoring it for a few seconds withdraws the question.
    clearAll() {
      if (!this.confirmClear) {
        this.confirmClear = true;
        this.confirmTimer = setTimeout(() => {
          this.confirmClear = false;
        }, 5000);

        return;
      }

      clearTimeout(this.confirmTimer);
      this.confirmClear = false;
      clearStaged();
      this.expanded = null;
      this.saved = null;
    },

    /**
     * Where Save leaves you.
     *
     * Collecting an app and installing it are one job done in two places, and the drawer used to
     * end at "Added 2 files" with no way through to either. These are that way through.
     */
    openApp() {
      this.$router.push({
        name:   DETAIL_ROUTE,
        params: {
          product: PRODUCT_NAME, cluster: BLANK_CLUSTER, resource: APP, id: this.saved.app
        },
      });
    },

    installApp() {
      this.$router.push({
        name:   CREATE_ROUTE,
        params: {
          product: PRODUCT_NAME, cluster: BLANK_CLUSTER, resource: APP_INSTANCE
        },
        query: { [APP_QUERY]: this.saved.app },
      });
    },

    updateContent(name, content) {
      const template = this.builder.templates.find((t) => t.name === name);

      if (template) {
        template.content = content;
      }
    },

    /**
     * Make an empty app to collect into.
     *
     * Created for real rather than staged, because the app is what everything else here is
     * selected against - a name that exists nowhere would leave the drawer pointing at nothing
     * and the Save button unable to say where it was saving to.
     */
    async createApp() {
      const name = (this.newName || '').trim();

      if (!name) {
        return;
      }

      this.saving = true;
      this.error = '';

      try {
        const app = await this.$store.dispatch('management/create', {
          type:     APP,
          metadata: { name },
          spec:     { templates: [], values: {} },
        });

        await app.save();
        await this.loadApps();

        this.builder.app = name;
        this.creating = false;
        this.newName = '';
      } catch (e) {
        this.error = e?.message || `Could not create ${ name }.`;
      } finally {
        this.saving = false;
      }
    },

    /**
     * Write what is staged into the selected app.
     *
     * Templates are appended rather than replacing what the app already has, and a name that
     * collides gets a number - adding to an app twice is the normal way this gets used, and the
     * second batch should not quietly delete the first.
     */
    async save() {
      this.saving = true;
      this.error = '';
      this.saved = null;

      try {
        const app = await this.$store.dispatch('management/find', {
          type: APP, id: this.builder.app, opt: { force: true },
        });

        const existing = app.spec?.templates || [];
        const taken = new Set(existing.map((template) => template.name));
        const added = this.builder.templates.map((template) => {
          let name = template.name;

          for (let i = 2; taken.has(name); i++) {
            name = template.name.replace(/\.yaml$/, `-${ i }.yaml`);
          }

          taken.add(name);

          return { name, content: template.content };
        });

        app.spec = {
          ...app.spec,
          templates:   [...existing, ...added],
          // Under what the app already has: a default somebody set outranks one an import guessed.
          values:      { ...this.builder.values, ...(app.spec?.values || {}) },
          valueLabels: { ...this.builder.labels, ...(app.spec?.valueLabels || {}) },
        };

        await app.save();

        this.saved = { app: this.builder.app, message: this.t('appsPlus.builder.saved', { count: added.length, app: this.builder.app }) };
        this.savedJustNow = true;
        setTimeout(() => {
          this.savedJustNow = false;
        }, 2000);
        clearStaged();
        await this.loadApps();
      } catch (e) {
        this.error = e?.message || 'Could not save.';
      } finally {
        this.saving = false;
      }
    },

    // ---------------------------------------------------------------- resize

    // DockPanel's grip says which edge it is; a left-docked drawer has only the one.
    onGrab(_edge, event) {
      this.drag = { startX: event.clientX, width: this.builder.width };
      window.addEventListener('mousemove', this.onDrag);
      window.addEventListener('mouseup', this.endGrab);
      event.preventDefault();
    },

    onDrag(event) {
      if (!this.drag) {
        return;
      }

      const width = this.drag.width + (event.clientX - this.drag.startX);

      resizeBuilder(Math.max(MIN_WIDTH, Math.min(width, window.innerWidth - 320)));
    },

    endGrab() {
      this.drag = null;
      window.removeEventListener('mousemove', this.onDrag);
      window.removeEventListener('mouseup', this.endGrab);
    },
  },
};
</script>

<template>
  <!--
    Docked at the left edge over the page, which overlay.ts moves over by the drawer's width (a sheet from the bottom on a
    phone, over the page). It was a Box in the body's flow, with nothing placing it: it pushed the page down, ran the width
    of the window under it and cut its words off (the fresh-install test, N15).
  -->
  <DockPanel
    v-if="builder.open"
    placement="left"
    layer="page"
    :size="builder.width"
    :dragging="!!drag"
    @grab="onGrab"
  >
    <Stack
      gap="1"
      fill
    >
      <Box pad="3">
        <Row
          justify="between"
          align="center"
        >
          <UiText weight="semibold">
            {{ t('appsPlus.builder.title') }}
          </UiText>
          <UiButton
            variant="tertiary"
            :aria-label="t('generic.close')"
            @click="close"
          >
            {{ t('generic.close') }}
          </UiButton>
        </Row>
      </Box>
      <Divider />

      <Box pad="3">
        <Stack gap="2">
          <template v-if="creating">
            <LabeledInput
              v-model:value="newName"
              :label="t('appsPlus.builder.newApp')"
              :placeholder="t('appsPlus.builder.newAppPlaceholder')"
              @keyup.enter="createApp"
            />
            <Row
              justify="end"
              gap="2"
            >
              <UiButton
                variant="tertiary"
                @click="creating = false"
              >
                {{ t('generic.cancel') }}
              </UiButton>
              <UiButton
                variant="secondary"
                :disabled="!newName.trim() || saving"
                @click="createApp"
              >
                {{ t('appsPlus.builder.create') }}
              </UiButton>
            </Row>
          </template>

          <template v-else>
            <LabeledSelect
              v-model:value="builder.app"
              :options="appOptions"
              :searchable="true"
              :append-to-body="false"
              :label="t('appsPlus.builder.app')"
              :placeholder="t('appsPlus.builder.appPlaceholder')"
            />
            <UiButton
              variant="tertiary"
              @click="creating = true"
            >
              {{ t('appsPlus.builder.newApp') }}
            </UiButton>
          </template>
        </Stack>
      </Box>
      <Divider />

      <Box
        pad="3"
        fill
        scroll="y"
      >
        <Stack gap="4">
          <UiBanner
            v-if="gone"
            color="warning"
            :label="t('appsPlus.builder.appGone', { app: gone })"
          />
          <UiText
            v-else-if="!builder.app"
            as="p"
            size="sm"
            tone="muted"
          >
            {{ t('appsPlus.builder.pickFirst') }}
          </UiText>
          <UiBanner
            v-if="error"
            color="error"
            :label="error"
          />
          <UiBanner
            v-for="notice in builder.notices"
            :key="notice.skipped"
            color="warning"
            :closable="true"
            :label="t('appsPlus.builder.skipped', notice)"
            @close="dismissNotice(notice.skipped)"
          />
          <!--
            What was saved, and the two things to do next, in place rather than as a success banner: the Save button
            says it is done (the notification rules).
          -->
          <Stack
            v-if="saved"
            gap="2"
            role="status"
          >
            <UiText>{{ saved.message }}</UiText>
            <Row gap="2">
              <UiButton
                variant="tertiary"
                @click="openApp"
              >
                {{ t('appsPlus.builder.openApp') }}
              </UiButton>
              <UiButton
                variant="tertiary"
                @click="installApp"
              >
                {{ t('appsPlus.action.createInstance') }}
              </UiButton>
            </Row>
          </Stack>

          <UiText
            v-if="!builder.templates.length"
            as="p"
            size="sm"
            tone="muted"
          >
            {{ t('appsPlus.builder.empty') }}
          </UiText>

          <Section
            v-for="group in groups"
            :key="group.kind"
            variant="label"
            level="4"
            :title="group.kind"
            :count="group.templates.length"
            gap="2"
          >
            <Card
              v-for="template in group.templates"
              :key="template.name"
              pad="2"
              gap="2"
              :tone="flashing === template.name ? 'accent' : (expanded === template.name ? 'raised' : 'plain')"
              :data-template="template.name"
            >
              <Row
                gap="2"
                align="center"
                justify="between"
              >
                <UiButton
                  variant="tertiary"
                  @click="toggle(template.name)"
                >
                  <Row
                    gap="2"
                    align="center"
                  >
                    <UiIcon
                      :name="expanded === template.name ? 'icon-chevron-down' : 'icon-chevron-right'"
                      size="sm"
                    />
                    <Stack gap="1">
                      <UiText
                        mono
                        size="sm"
                      >
                        {{ template.name }}
                      </UiText>
                      <UiText
                        v-if="template.source"
                        size="xs"
                        tone="muted"
                        truncate
                      >
                        {{ template.source }}
                      </UiText>
                    </Stack>
                  </Row>
                </UiButton>

                <UiButton
                  variant="tertiary"
                  size="small"
                  @click="remove(template.name)"
                >
                  {{ t('generic.remove') }}
                </UiButton>
              </Row>

              <Row
                v-for="ref in danglingByName[template.name]"
                :key="`${ template.name }-${ ref.kind }-${ ref.name }`"
                gap="1"
                align="center"
              >
                <UiIcon
                  name="icon-warning"
                  size="xs"
                  tone="attention"
                />
                <UiText
                  size="xs"
                  tone="attention"
                >
                  {{ t('appsPlus.builder.dangling', { kind: ref.kind, name: ref.name }) }}
                </UiText>
              </Row>

              <template v-if="expanded === template.name">
                <Divider />
                <Row gap="1">
                  <UiChip
                    v-for="tab in ['fields', 'yaml']"
                    :key="tab"
                    :selected="view === tab"
                    size="xs"
                    @click="view = tab"
                  >
                    {{ t(tab === 'fields' ? 'appsPlus.fields.tab' : 'appsPlus.fields.yamlTab') }}
                  </UiChip>
                </Row>

                <Box
                  v-if="view === 'fields'"
                  scroll="y"
                >
                  <FieldPicker
                    :content="template.content"
                    :values="builder.values"
                    :labels="builder.labels"
                    @update:content="v => updateContent(template.name, v)"
                    @update:values="v => builder.values = v"
                    @update:labels="v => builder.labels = v"
                  />
                </Box>

                <Box
                  v-else
                  scroll="both"
                >
                  <YamlEditor
                    :key="template.name"
                    :value="template.content"
                    :hide-preview-buttons="true"
                    @update:value="v => updateContent(template.name, v)"
                  />
                </Box>
              </template>
            </Card>
          </Section>
        </Stack>
      </Box>

      <Divider />
      <Box pad="3">
        <Row
          justify="between"
          gap="2"
        >
          <UiButton
            variant="tertiary"
            :disabled="!builder.templates.length"
            @click="clearAll"
          >
            {{ confirmClear ? t('appsPlus.builder.clearConfirm', { count: builder.templates.length }) : t('appsPlus.builder.clear') }}
          </UiButton>
          <UiButton
            variant="primary"
            :disabled="!canSave"
            :busy="saving"
            :done="savedJustNow"
            done-label="Saved"
            @click="save"
          >
            {{ t('appsPlus.builder.save', { count: builder.templates.length }) }}
          </UiButton>
        </Row>
      </Box>
    </Stack>
  </DockPanel>
</template>
