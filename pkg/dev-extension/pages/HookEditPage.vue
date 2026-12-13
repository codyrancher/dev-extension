<script>
// Lazy-loaded `/hooks/:id` inline editor (`reviews/phase3-plan-design.md` §2, `design.md` §4.1).
// Loaded via dynamic `import(/* webpackChunkName: "hooks-editor" */)` so zero-hook tabs pay 0 B (`R-1`).
// Supports `UiCodeEditor` + 500 ms debounced unsaved live preview (`W-8`), `HookNavEditor` (`N-7`),
// Save (`savedBy: 'editor'`), Enable/Disable, Versions, Delete, external-edit conflict, and unsaved-leave guard.
import { markRaw } from 'vue';
import { isAdminUser } from '@shell/store/type-map';
import { getMyHook, getMyHookVersions } from '../api';
import { DEV_PRODUCT, BLANK_CLUSTER, HOOKS_ROUTE, TOOLS_ROUTE } from '../config/constants';
import { isNarrow, onNarrowChange } from '../design/narrow';
import { settingsSource } from '../settings-source';
import {
  hooksState,
  refreshMyHooks,
  saveSingleHook,
  toggleSingleHook,
  deleteSingleHook,
  openHooksWorkspaceFor,
} from '../hooks/loader';
import { isNavYaml } from '../hooks/nav-yaml.mjs';
import { compileHookPreview } from '../hooks/preview';
import {
  hookDisplayTitle,
  hookDeleteCopy,
  hookStarterTemplate,
} from '../hooks/ui-state.mjs';
import HookNavEditor from '../components/hooks/HookNavEditor.vue';
import HookPromptHelp from '../components/hooks/HookPromptHelp.vue';
import HookToolEditor from '../components/hooks/HookToolEditor.vue';
import HookVersionsModal from '../components/hooks/HookVersionsModal.vue';
import {
  Box, Card, Page, Row, Section, Spacer, SplitLayout, Stack, UiBadge, UiCodeEditor,
  UiCombobox, UiDialog, UiDisclosure, UiEmptyState, UiFacts, UiLink, UiList, UiListRow,
  UiNavItem, UiQuote, UiSegmented, UiSkeleton, UiSpinner, UiSplitButton, UiStatusLine, UiText,
} from '../ui';

const PREVIEW_DEBOUNCE_MS = 500;

export default {
  name: 'HookEditPage',

  components: {
    Box, Card, Page, Row, Section, Spacer, SplitLayout, Stack, UiBadge, UiCodeEditor,
    UiCombobox, UiDialog, UiDisclosure, UiEmptyState, UiFacts, UiLink, UiList, UiListRow,
    UiNavItem, UiQuote, UiSegmented, UiSkeleton, UiSpinner, UiSplitButton, UiStatusLine, UiText,
    HookNavEditor, HookPromptHelp, HookToolEditor, HookVersionsModal,
  },

  beforeRouteLeave(_to, _from, next) {
    if (!this.isDirty || this.allowLeave) {
      next();

      return;
    }
    this.pendingLeaveNext = next;
    this.leaveDialogOpen = true;
  },

  data() {
    return {
      hooksState,
      narrow:             isNarrow(),
      stopNarrow:         null,
      loading:            true,
      notFound:           false,
      hook:               null,
      source:             '',
      savedSource:        '',
      savedVersion:       1,
      viewMode:           'both',
      saving:             false,
      savedJustNow:       false,
      saveMessage:        '',
      saveError:          '',
      fieldErrors:        {},
      externalVersion:    0,
      previewing:         false,
      previewTimer:       null,
      previewComponent:   null,
      previewNav:         null,
      previewUnstable:    false,
      previewMountError:  '',
      problems:           [],
      problemsOpen:       false,
      workspaceParam:     '',
      versionsOpen:       false,
      confirmDeleteOpen:  false,
      deleting:           false,
      leaveDialogOpen:    false,
      allowLeave:         false,
      pendingLeaveNext:   null,
    };
  },

  computed: {
    admin() {
      if (!this.$store?.state?.managementReady) {
        return false;
      }
      try {
        return !!isAdminUser(this.$store.getters);
      } catch {
        return false;
      }
    },

    hookId() {
      return String(this.$route?.params?.id || '').trim();
    },

    hooksListTo() {
      return {
        name:   HOOKS_ROUTE,
        params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER },
      };
    },

    title() {
      return this.hook ? hookDisplayTitle(this.hook) : this.hookId;
    },

    isDirty() {
      return this.source !== this.savedSource;
    },

    isNav() {
      return this.hook?.kind === 'nav';
    },

    isModule() {
      return this.hook?.kind === 'module';
    },

    isPage() {
      return this.hook?.kind === 'page';
    },

    isTool() {
      return this.hook?.kind === 'tool';
    },

    hasWorkspaceParam() {
      return Boolean(this.isPage && String(this.hook?.path || '').includes(':workspace'));
    },

    editorLanguage() {
      if (this.isNav) {
        return isNavYaml(this.source) ? 'yaml' : 'javascript';
      }
      if (this.isModule) {
        return 'javascript';
      }

      return 'vue';
    },

    factsRows() {
      if (!this.hook) {
        return [];
      }
      const ver = this.narrow ? `v${ this.savedVersion }` : `version ${ this.savedVersion }`;

      if (this.isTool) {
        const toolKind = String(this.hook.toolKind || `u-${ this.hook.id }`);

        return [
          { k: 'Kind', v: 'Tool', bare: true },
          { k: 'Tool', v: toolKind, bare: true },
          { k: 'Version', v: ver, bare: true },
        ];
      }
      if (this.isNav) {
        const form = isNavYaml(this.source) ? 'as a list' : 'as code';

        return [
          { k: 'Kind', v: 'Navigation', bare: true },
          { k: 'Version', v: ver, bare: true },
          { k: 'Format', v: form, bare: true },
        ];
      }
      if (this.isModule) {
        return [
          { k: 'Kind', v: 'Shared code', bare: true },
          { k: 'Version', v: ver, bare: true },
        ];
      }
      const p = this.hook.path ? `/${ this.hook.path }` : '/';
      const kindText = this.hook.replaces ? 'replaces the original' : 'new page';

      if (this.narrow) {
        return [
          { k: 'Kind', v: 'Page', bare: true },
          { k: 'Path', v: p, bare: true },
          { k: 'Version', v: ver, bare: true },
        ];
      }

      return [
        { k: 'Kind', v: 'Page', bare: true },
        { k: 'Mode', v: kindText, bare: true },
        { k: 'Path', v: p, bare: true },
        { k: 'Version', v: ver, bare: true },
      ];
    },

    viewOptions() {
      if (this.isModule) {
        return [];
      }
      if (this.isTool) {
        return [
          { id: 'form', label: 'Form' },
          { id: 'yaml', label: 'YAML' },
        ];
      }
      if (this.isNav) {
        return this.narrow
          ? [
            { id: 'list', label: 'List' },
            { id: 'preview', label: 'Preview' },
            { id: 'code', label: 'Code' },
          ]
          : [
            { id: 'list', label: 'List' },
            { id: 'code', label: 'Code' },
          ];
      }

      return this.narrow
        ? [
          { id: 'code', label: 'Code' },
          { id: 'preview', label: 'Preview' },
        ]
        : [
          { id: 'code', label: 'Code' },
          { id: 'both', label: 'Both' },
          { id: 'preview', label: 'Preview' },
        ];
    },

    showEditorPane() {
      if (this.isTool) {
        return false;
      }
      if (this.isModule) {
        return true;
      }

      return this.viewMode === 'code' || this.viewMode === 'both' || this.viewMode === 'list';
    },

    showPreviewPane() {
      if (this.isModule || this.isTool) {
        return false;
      }
      if (this.isNav && !this.narrow) {
        return this.viewMode === 'list' || this.viewMode === 'code';
      }

      return this.viewMode === 'both' || this.viewMode === 'preview';
    },

    hasConflict() {
      return this.externalVersion > this.savedVersion;
    },

    saveFaceLabel() {
      if (this.savedJustNow) {
        return 'Saved';
      }

      return this.hasConflict ? 'Save over it' : 'Save';
    },

    saveActions() {
      const opts = [
        { id: 'save', label: this.hasConflict ? 'Save over it' : 'Save' },
      ];

      if (this.hasConflict) {
        opts.push({ id: 'load-external', label: `Load version ${ this.externalVersion } and drop your changes` });
      }
      if (this.isPage && this.hook?.path) {
        opts.push({ id: 'save-open', label: 'Save and open the page' });
      } else if (this.isTool) {
        opts.push({ id: 'open-tools', label: 'Open on the Tools page' });
      }
      opts.push({ id: 'versions', label: 'Versions' });
      opts.push({ id: 'edit-agent', label: 'Edit with your agent' });
      opts.push({ id: 'open-workspace', label: 'Open your hooks workspace' });
      if (this.isDirty) {
        opts.push({ id: 'discard', label: 'Discard changes' });
      }
      if (!this.hook?.adminDisabled && !(this.hook?.enabled === false && this.hooksState.adminOffBy)) {
        opts.push({ id: 'toggle', label: this.hook?.enabled === false ? 'Turn on' : 'Turn off' });
      }
      opts.push({ id: 'delete', label: 'Delete' });

      return opts;
    },

    notFoundActions() {
      return [
        { id: 'make-it', label: 'Make it' },
        { id: 'back-hooks', label: 'Back to Hooks' },
      ];
    },

    deleteDialogCopy() {
      if (!this.hook) {
        return { title: '', message: '', confirmLabel: 'Delete' };
      }
      const all = Array.isArray(this.hooksState.hooks) ? this.hooksState.hooks : [];
      const dependents = this.hook.kind === 'module'
        ? all
          .filter((h) => h.id !== this.hook.id && typeof h.source === 'string' && new RegExp(`['"]\\.\\/${ this.hook.id }(?:\\.js)?['"]`).test(h.source))
          .map((h) => hookDisplayTitle(h))
        : [];
      const navHook = all.find((h) => h.kind === 'nav');
      const inBar = Boolean(this.hook.kind === 'page' && navHook && typeof navHook.source === 'string' && navHook.source.includes(this.hook.id));

      return hookDeleteCopy(this.hook, { dependents, inBar });
    },

    problemsSummary() {
      const n = this.problems.length;

      if (n === 1) {
        return `1 problem: line ${ this.problems[0].line }`;
      }

      return `${ n } problems`;
    },

    previewHeaderNote() {
      if (this.isDirty) {
        return 'Not saved. Presses here are real.';
      }

      return `Version ${ this.savedVersion }`;
    },

    workspaceOptions() {
      return this.workspaceParam ? [this.workspaceParam] : [];
    },
  },

  watch: {
    hookId() {
      void this.loadHook();
    },

    source() {
      if (!this.loading && this.hook) {
        this.schedulePreview();
      }
    },

    workspaceParam() {
      if (!this.loading && this.hook) {
        this.schedulePreview();
      }
    },

    'hooksState.versionBump'() {
      if (!this.hook) {
        return;
      }
      const latest = (this.hooksState.hooks || []).find((h) => h.id === this.hook.id);

      if (latest && Number(latest.version || 1) > this.savedVersion) {
        if (this.isDirty) {
          this.externalVersion = Number(latest.version);
        } else {
          this.hook = { ...latest };
          this.savedVersion = Number(latest.version);
          if (typeof latest.source === 'string' && latest.source) {
            this.source = latest.source;
            this.savedSource = latest.source;
          }
        }
      }
    },
  },

  mounted() {
    this.stopNarrow = onNarrowChange((val) => {
      this.narrow = val;
      if (val && this.viewMode === 'both') {
        this.viewMode = 'code';
      }
    });
    void this.loadHook();
  },

  beforeUnmount() {
    clearTimeout(this.previewTimer);
    this.stopNarrow?.();
  },

  methods: {
    async loadHook() {
      if (!this.hookId) {
        this.notFound = true;
        this.loading = false;

        return;
      }
      this.loading = true;
      this.notFound = false;
      this.saveError = '';
      this.saveMessage = '';
      this.externalVersion = 0;
      try {
        const res = await getMyHook(this.hookId);
        const raw = (res && typeof res === 'object' && res.hook && typeof res.hook === 'object' ? res.hook : res);

        if (!raw || typeof raw !== 'object') {
          this.notFound = true;

          return;
        }
        const meta = raw.meta && typeof raw.meta === 'object' ? raw.meta : {};
        const kind = raw.kind || meta.kind || 'page';
        const src = typeof raw.source === 'string' ? raw.source : String(meta.source || '');
        const ver = Number(raw.version || meta.version || 1);

        this.hook = {
          id:                  this.hookId,
          kind,
          title:               String(raw.title || meta.title || this.hookId),
          path:                String(raw.path || meta.path || ''),
          version:             ver,
          enabled:             (raw.enabled ?? meta.enabled) !== false && !Boolean(raw.adminDisabled ?? meta.adminDisabled),
          unstable:            Boolean(raw.unstable ?? meta.unstable),
          apiVersion:          Number(raw.apiVersion || meta.apiVersion || 1),
          replaces:            Boolean(raw.replaces ?? meta.replaces),
          source:              src,
          toolName:            String(raw.toolName || meta.toolName || ''),
          toolKind:            String(raw.toolKind || meta.toolKind || ''),
          image:               String(raw.image || meta.image || ''),
          port:                Number(raw.port || meta.port || 0),
          scheme:              String(raw.scheme || meta.scheme || ''),
          what:                String(raw.what || meta.what || ''),
          adminDisabled:       Boolean(raw.adminDisabled ?? meta.adminDisabled),
          adminDisabledBy:     String(raw.adminDisabledBy || meta.adminDisabledBy || ''),
          adminDisabledReason: String(raw.adminDisabledReason || meta.adminDisabledReason || ''),
          adminDisabledAt:     String(raw.adminDisabledAt || meta.adminDisabledAt || ''),
        };
        this.savedSource = src;
        this.savedVersion = ver;
        this.source = src;

        // Default view mode per kind & viewport.
        if (kind === 'tool') {
          this.viewMode = 'form';
        } else if (kind === 'nav') {
          this.viewMode = isNavYaml(src) ? 'list' : 'code';
        } else if (kind === 'module') {
          this.viewMode = 'code';
        } else {
          this.viewMode = this.narrow ? 'code' : 'both';
        }

        // If opened with ?version=<n>, load that version's source into the draft buffer.
        const reqVer = Number(this.$route?.query?.version || 0);

        if (reqVer > 0 && reqVer !== ver) {
          try {
            const hist = await getMyHookVersions(this.hookId);
            const match = (hist?.versions || []).find((v) => Number(v.version) === reqVer);

            if (match && typeof match.source === 'string') {
              this.source = match.source;
            }
          } catch {
            // Fall back to current version source.
          }
        }

        this.runPreviewNow();
      } catch {
        this.notFound = true;
      } finally {
        this.loading = false;
      }
    },

    schedulePreview() {
      if (this.isTool) {
        return;
      }
      clearTimeout(this.previewTimer);
      this.previewing = true;
      this.previewTimer = setTimeout(() => {
        this.runPreviewNow();
      }, PREVIEW_DEBOUNCE_MS);
    },

    runPreviewNow() {
      if (!this.hook || this.isTool) {
        this.previewing = false;

        return;
      }
      const modules = {};

      for (const h of (this.hooksState.hooks || [])) {
        if (h.kind === 'module' && h.enabled !== false) {
          modules[h.id] = h;
        }
      }
      this.previewMountError = '';
      const res = compileHookPreview(this.hook, this.source, {
        modules,
        settings:     settingsSource.settings || {},
        workspace:    this.workspaceParam || undefined,
        rancherStore: this.$store,
        onError:      (err) => {
          this.previewMountError = err?.message || String(err);
        },
      });

      this.previewing = false;
      this.previewUnstable = Boolean(res.unstable);
      this.problems = res.problems || [];
      if (res.ok) {
        if (res.component) {
          this.previewComponent = markRaw(res.component);
        }
        if (res.navPreview) {
          this.previewNav = res.navPreview;
        }
      }
      // On compile error, keep last working previewComponent / previewNav mounted (W-8).
    },

    focusProblemLine(line) {
      if (this.viewMode === 'preview' || this.viewMode === 'list') {
        this.viewMode = this.narrow ? 'code' : (this.isNav ? 'code' : 'both');
      }
      this.$nextTick(() => {
        this.$refs.codeEditor?.focusLine?.(line);
      });
    },

    async saveHook(openAfter = false) {
      if (!this.hook || this.saving || (!this.isDirty && !this.hasConflict)) {
        return;
      }
      this.saving = true;
      this.saveError = '';
      this.saveMessage = '';
      this.fieldErrors = {};
      try {
        const res = await saveSingleHook(this.hook.id, {
          kind:       this.hook.kind,
          title:      this.hook.title,
          path:       this.hook.path,
          apiVersion: this.hook.apiVersion || 1,
          source:     this.source,
          savedBy:    'editor',
        });
        const nextVer = Number(res?.version || this.savedVersion + 1);
        const nextMeta = res?.meta && typeof res.meta === 'object' ? res.meta : {};

        this.savedSource = this.source;
        this.savedVersion = nextVer;
        this.externalVersion = 0;
        this.hook = {
          ...this.hook,
          title:    String(nextMeta.title || res?.title || this.hook.title),
          version:  nextVer,
          source:   this.source,
          unstable: this.previewUnstable,
          ...(nextMeta.toolKind ? { toolKind: String(nextMeta.toolKind) } : {}),
          ...(nextMeta.image ? { image: String(nextMeta.image) } : {}),
        };
        this.savedJustNow = true;
        this.saveMessage = this.isTool
          ? `Saved as version ${ nextVer }.`
          : `Saved as version ${ nextVer }. Your open tabs show it within seconds.`;
        setTimeout(() => {
          this.savedJustNow = false;
        }, 1000);
        if (openAfter && this.isPage && this.hook.path) {
          this.allowLeave = true;
          this.$router?.push?.(`/${ DEV_PRODUCT }/c/${ BLANK_CLUSTER }/${ this.hook.path }`);
        }
      } catch (err) {
        this.saveError = err instanceof Error ? err.message : String(err);
        if (err && typeof err === 'object' && err.fields && typeof err.fields === 'object') {
          this.fieldErrors = { ...err.fields };
        }
      } finally {
        this.saving = false;
      }
    },

    async onActionPick(id) {
      if (id === 'save') {
        await this.saveHook(false);

        return;
      }
      if (id === 'save-open') {
        await this.saveHook(true);

        return;
      }
      if (id === 'open-tools') {
        this.$router?.push?.({
          name:   TOOLS_ROUTE,
          params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER },
        });

        return;
      }
      if (id === 'load-external') {
        await this.loadHook();

        return;
      }
      if (id === 'versions') {
        this.versionsOpen = true;

        return;
      }
      if (id === 'edit-agent') {
        await openHooksWorkspaceFor(this.hook.id).catch(() => undefined);

        return;
      }
      if (id === 'open-workspace') {
        await openHooksWorkspaceFor('').catch(() => undefined);

        return;
      }
      if (id === 'discard') {
        this.source = this.savedSource;
        this.saveError = '';
        this.saveMessage = '';

        return;
      }
      if (id === 'toggle') {
        await toggleSingleHook(this.hook.id, this.hook.enabled === false);
        this.hook = { ...this.hook, enabled: this.hook.enabled === false };

        return;
      }
      if (id === 'delete') {
        this.confirmDeleteOpen = true;
      }
    },

    async onNotFoundPick(id) {
      if (id === 'back-hooks') {
        this.$router?.push?.(this.hooksListTo);

        return;
      }
      if (id === 'make-it') {
        const isNavId = this.hookId === 'nav';
        const kind = isNavId ? 'nav' : 'page';
        const path = isNavId ? '' : this.hookId;
        const source = hookStarterTemplate({ kind, id: this.hookId, title: this.hookId, path });

        await saveSingleHook(this.hookId, {
          kind,
          title:   isNavId ? 'Bar and menu' : this.hookId,
          path,
          source,
          savedBy: 'editor',
        });
        await this.loadHook();
      }
    },

    onOpenVersion({ source }) {
      if (typeof source === 'string') {
        this.source = source;
      }
    },

    onRestored() {
      void this.loadHook();
    },

    async confirmRemove() {
      if (!this.hook || this.deleting) {
        return;
      }
      this.deleting = true;
      try {
        await deleteSingleHook(this.hook.id);
        this.confirmDeleteOpen = false;
        this.allowLeave = true;
        this.$router?.push?.(this.hooksListTo);
      } finally {
        this.deleting = false;
      }
    },

    confirmLeave() {
      const next = this.pendingLeaveNext;

      this.leaveDialogOpen = false;
      this.pendingLeaveNext = null;
      this.allowLeave = true;
      next?.();
    },

    cancelLeave() {
      const next = this.pendingLeaveNext;

      this.leaveDialogOpen = false;
      this.pendingLeaveNext = null;
      next?.(false);
    },
  },
};
</script>

<template>
  <Page
    v-if="loading"
    :title="hookId || 'Hook'"
    width="wide"
    data-testid="dev-hook-edit-loading"
  >
    <Stack
      gap="3"
      aria-busy="true"
    >
      <UiSkeleton width="40%" />
      <UiSkeleton width="100%" />
      <UiSkeleton width="85%" />
    </Stack>
  </Page>

  <Page
    v-else-if="notFound"
    title="Hooks"
    width="content"
    data-testid="dev-hook-edit-not-found"
  >
    <UiEmptyState
      icon="icon-code"
      :title="`You have no hook called ${ hookId }.`"
      description="It may have been deleted, or the link was to someone else's hook."
    >
      <template #actions>
        <UiSplitButton
          variant="primary"
          :options="notFoundActions"
          label="Make it"
          testid="dev-hook-edit-make-it"
          @pick="onNotFoundPick"
        >
          Make it
        </UiSplitButton>
      </template>
    </UiEmptyState>
  </Page>

  <Page
    v-else
    :title="title"
    phone-actions="foot"
    width="wide"
    data-testid="dev-hook-edit-page"
  >
    <template #eyebrow>
      <UiLink
        :to="hooksListTo"
        data-testid="dev-hook-edit-eyebrow"
      >
        Hooks
      </UiLink>
    </template>

    <template #actions>
      <UiSplitButton
        variant="primary"
        :options="saveActions"
        :face-disabled="!isDirty && !hasConflict"
        :busy="saving"
        :done="savedJustNow"
        done-label="Saved"
        :label="saveFaceLabel"
        testid="dev-hook-edit-save"
        @pick="onActionPick"
      >
        {{ saveFaceLabel }}
      </UiSplitButton>
    </template>

    <Stack gap="4">
      <Row
        gap="3"
        align="center"
        wrap
      >
        <UiFacts
          layout="strip"
          :rows="factsRows"
          data-testid="dev-hook-edit-facts"
        />
        <UiBadge
          v-if="hook.unstable || previewUnstable"
          tone="attention"
        >
          Unstable
        </UiBadge>
        <UiBadge
          v-if="hook.enabled === false"
          tone="idle"
        >
          Off
        </UiBadge>
        <HookPromptHelp
          :kind="hook.kind"
          mode="edit"
          :hook-id="hook.id"
          testid="dev-hook-edit-help"
        />
        <Spacer />
        <UiSegmented
          v-if="viewOptions.length > 0"
          v-model="viewMode"
          :options="viewOptions"
          label="Editor view"
          testid="dev-hook-edit-view"
        />
      </Row>

      <UiStatusLine
        v-if="hasConflict"
        state="warn"
        strong
        data-testid="dev-hook-edit-conflict"
      >
        Your agent saved version {{ externalVersion }} while you were editing.
        <template #fix>
          Save puts yours over it as version {{ externalVersion + 1 }}; Versions shows both.
        </template>
      </UiStatusLine>

      <UiStatusLine
        v-if="saveError"
        state="error"
        data-testid="dev-hook-edit-save-error"
      >
        {{ saveError }}
      </UiStatusLine>

      <UiStatusLine
        v-else-if="saveMessage"
        state="ok"
        data-testid="dev-hook-edit-save-ok"
      >
        {{ saveMessage }}
      </UiStatusLine>

      <UiStatusLine
        v-if="hook.adminDisabled"
        state="idle"
        data-testid="dev-hook-edit-admin-off"
      >
        {{ hook.adminDisabledBy || 'An administrator' }} turned this hook off.
        <template
          v-if="hook.adminDisabledReason"
          #quote
        >
          <UiQuote>{{ hook.adminDisabledReason }}</UiQuote>
        </template>
        <template #fix>
          Only an administrator can turn it back on. You can still edit and save it.
        </template>
      </UiStatusLine>

      <UiStatusLine
        v-else-if="hook.enabled === false"
        state="idle"
        data-testid="dev-hook-edit-off-notice"
      >
        This hook is off. It runs again when you turn it on.
      </UiStatusLine>

      <HookToolEditor
        v-if="isTool"
        v-model="source"
        :view-mode="viewMode"
        :hook-id="hook.id"
        :saved="true"
        :narrow="narrow"
        :field-errors="fieldErrors"
        @save="saveHook(false)"
      />

      <HookNavEditor
        v-else-if="isNav && viewMode === 'list'"
        v-model="source"
        :rendered-preview="previewNav"
      />

      <SplitLayout
        v-else-if="showEditorPane && showPreviewPane"
        side-at="end"
        side-width="560px"
        gap="4"
      >
        <Stack gap="3">
          <UiCodeEditor
            ref="codeEditor"
            v-model="source"
            :language="editorLanguage"
            :errors="problems"
            min-height="420px"
            :aria-label="`Source code for ${ title }`"
            data-testid="dev-hook-edit-code"
            @save="saveHook(false)"
          />

          <Section
            v-if="problems.length > 0 && !narrow"
            :title="`Problems (${ problems.length })`"
            boxed
            data-testid="dev-hook-edit-problems"
          >
            <Stack gap="1">
              <UiNavItem
                v-for="(prob, idx) in problems"
                :key="idx"
                as="button"
                @click="focusProblemLine(prob.line)"
              >
                Line {{ prob.line }}: {{ prob.message }}
              </UiNavItem>
            </Stack>
          </Section>

          <UiDisclosure
            v-else-if="problems.length > 0 && narrow"
            v-model:open="problemsOpen"
            row
            tone="error"
            data-testid="dev-hook-edit-problems-mobile"
          >
            <template #summary>
              {{ problemsSummary }}
            </template>
            <Stack gap="1">
              <UiNavItem
                v-for="(prob, idx) in problems"
                :key="idx"
                as="button"
                @click="focusProblemLine(prob.line)"
              >
                Line {{ prob.line }}: {{ prob.message }}
              </UiNavItem>
            </Stack>
          </UiDisclosure>
        </Stack>

        <template #side>
          <Card data-testid="dev-hook-edit-preview">
            <Stack gap="3">
              <Row
                gap="2"
                align="center"
              >
                <UiText weight="semibold">
                  Preview
                </UiText>
                <UiText
                  size="xs"
                  tone="muted"
                >
                  {{ previewHeaderNote }}
                </UiText>
                <Spacer />
                <Row
                  v-if="previewing"
                  gap="1"
                  align="center"
                >
                  <UiSpinner size="xs" />
                  <UiText
                    size="xs"
                    tone="muted"
                  >
                    Updating…
                  </UiText>
                </Row>
              </Row>

              <UiCombobox
                v-if="hasWorkspaceParam"
                v-model="workspaceParam"
                :options="workspaceOptions"
                placeholder="Choose a workspace"
                aria-label="Workspace"
                input-test-id="dev-hook-edit-workspace-picker"
              />

              <UiStatusLine
                v-if="previewMountError"
                state="error"
              >
                {{ previewMountError }}
              </UiStatusLine>

              <Box
                v-if="isNav && previewNav"
                pad="2"
              >
                <Stack gap="3">
                  <UiText
                    size="xs"
                    weight="semibold"
                    tone="muted"
                  >
                    The bar
                  </UiText>
                  <Row
                    gap="2"
                    wrap
                  >
                    <UiBadge
                      v-for="item in previewNav.bar"
                      :key="item.id"
                    >
                      {{ item.label }}
                    </UiBadge>
                  </Row>
                  <UiText
                    size="xs"
                    weight="semibold"
                    tone="muted"
                  >
                    The Workbench menu
                  </UiText>
                  <UiList>
                    <UiListRow
                      v-for="item in previewNav.menu"
                      :key="item.id"
                    >
                      <template #title>
                        <UiText size="sm">
                          {{ item.label }}
                        </UiText>
                      </template>
                    </UiListRow>
                  </UiList>
                </Stack>
              </Box>

              <component
                :is="previewComponent"
                v-else-if="previewComponent"
              />
            </Stack>
          </Card>
        </template>
      </SplitLayout>

      <Stack
        v-else-if="showEditorPane"
        gap="3"
      >
        <UiCodeEditor
          ref="codeEditor"
          v-model="source"
          :language="editorLanguage"
          :errors="problems"
          min-height="420px"
          :aria-label="`Source code for ${ title }`"
          data-testid="dev-hook-edit-code"
          @save="saveHook(false)"
        />

        <Section
          v-if="problems.length > 0 && !narrow"
          :title="`Problems (${ problems.length })`"
          boxed
          data-testid="dev-hook-edit-problems"
        >
          <Stack gap="1">
            <UiNavItem
              v-for="(prob, idx) in problems"
              :key="idx"
              as="button"
              @click="focusProblemLine(prob.line)"
            >
              Line {{ prob.line }}: {{ prob.message }}
            </UiNavItem>
          </Stack>
        </Section>

        <UiDisclosure
          v-else-if="problems.length > 0 && narrow"
          v-model:open="problemsOpen"
          row
          tone="error"
          data-testid="dev-hook-edit-problems-mobile"
        >
          <template #summary>
            {{ problemsSummary }}
          </template>
          <Stack gap="1">
            <UiNavItem
              v-for="(prob, idx) in problems"
              :key="idx"
              as="button"
              @click="focusProblemLine(prob.line)"
            >
              Line {{ prob.line }}: {{ prob.message }}
            </UiNavItem>
          </Stack>
        </UiDisclosure>
      </Stack>

      <Card
        v-else-if="showPreviewPane"
        data-testid="dev-hook-edit-preview"
      >
        <Stack gap="3">
          <Row
            gap="2"
            align="center"
          >
            <UiText weight="semibold">
              Preview
            </UiText>
            <UiText
              size="xs"
              tone="muted"
            >
              {{ previewHeaderNote }}
            </UiText>
            <Spacer />
            <Row
              v-if="previewing"
              gap="1"
              align="center"
            >
              <UiSpinner size="xs" />
              <UiText
                size="xs"
                tone="muted"
              >
                Updating…
              </UiText>
            </Row>
          </Row>

          <UiStatusLine
            v-if="previewMountError"
            state="error"
          >
            {{ previewMountError }}
          </UiStatusLine>

          <Box
            v-if="isNav && previewNav"
            pad="2"
          >
            <Stack gap="3">
              <UiText
                size="xs"
                weight="semibold"
                tone="muted"
              >
                The bar
              </UiText>
              <Row
                gap="2"
                wrap
              >
                <UiBadge
                  v-for="item in previewNav.bar"
                  :key="item.id"
                >
                  {{ item.label }}
                </UiBadge>
              </Row>
              <UiText
                size="xs"
                weight="semibold"
                tone="muted"
              >
                The Workbench menu
              </UiText>
              <UiList>
                <UiListRow
                  v-for="item in previewNav.menu"
                  :key="item.id"
                >
                  <template #title>
                    <UiText size="sm">
                      {{ item.label }}
                    </UiText>
                  </template>
                </UiListRow>
              </UiList>
            </Stack>
          </Box>

          <component
            :is="previewComponent"
            v-else-if="previewComponent"
          />
        </Stack>
      </Card>
    </Stack>

    <HookVersionsModal
      v-if="versionsOpen && hook"
      :hook="hook"
      @close="versionsOpen = false"
      @open-version="onOpenVersion"
      @restored="onRestored"
    />

    <UiDialog
      v-if="confirmDeleteOpen"
      :title="deleteDialogCopy.title"
      :message="deleteDialogCopy.message"
      :confirm-label="deleteDialogCopy.confirmLabel"
      danger
      :busy="deleting"
      @confirm="confirmRemove"
      @cancel="confirmDeleteOpen = false"
    />

    <UiDialog
      v-if="leaveDialogOpen"
      title="Leave without saving?"
      :message="`Your changes to ${ title } are not saved, and leaving drops them.`"
      confirm-label="Leave"
      danger
      @confirm="confirmLeave"
      @cancel="cancelLeave"
    />
  </Page>
</template>
