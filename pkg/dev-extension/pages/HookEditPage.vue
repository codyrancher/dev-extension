<script>
// Lazy-loaded `/hooks/:id` inline editor (`reviews/phase3-plan-design.md` §2, `design.md` §4.1).
// Loaded via dynamic `import(/* webpackChunkName: "hooks-editor" */)` so zero-hook tabs pay 0 B (`R-1`).
// Supports `UiCodeEditor` + 500 ms debounced unsaved live preview (`W-8`), `HookNavEditor` (`N-7`),
// Save (`savedBy: 'editor'`), Enable/Disable, Versions, Delete, external-edit conflict, and unsaved-leave guard.
import { markRaw } from 'vue';
import { isAdminUser } from '@shell/store/type-map';
import { getMyHook, getMyHooksContext, getMyHookVersions } from '../api';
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
import { getChatHookTemplate } from '../hooks/chat-templates.mjs';
import {
  chatContextBudgetStatus,
  chatHookAgentsFact,
  chatHookSigilChip,
  formatContextKiB,
  hookDisplayTitle,
  hookDeleteCopy,
  hookStarterTemplate,
  utf8ByteLength,
} from '../hooks/ui-state.mjs';
import ChatHookModalHost from '../components/chat/ChatHookModalHost.vue';
import HookNavEditor from '../components/hooks/HookNavEditor.vue';
import HookPromptHelp from '../components/hooks/HookPromptHelp.vue';
import HookToolEditor from '../components/hooks/HookToolEditor.vue';
import HookVersionsModal from '../components/hooks/HookVersionsModal.vue';
import {
  Box, Card, Divider, Page, Row, Section, Spacer, SplitLayout, Stack, UiBadge, UiCodeEditor,
  UiCombobox, UiDialog, UiDisclosure, UiEmptyState, UiFacts, UiField, UiInput, UiLink, UiList,
  UiListRow, UiNavItem, UiQuote, UiResultLine, UiSegmented, UiSkeleton, UiSpinner, UiSplitButton,
  UiStatusLine, UiSwitch, UiText, UiTextarea,
} from '../ui';

const PREVIEW_DEBOUNCE_MS = 500;

export default {
  name: 'HookEditPage',

  components: {
    Box, Card, Divider, Page, Row, Section, Spacer, SplitLayout, Stack, UiBadge, UiCodeEditor,
    UiCombobox, UiDialog, UiDisclosure, UiEmptyState, UiFacts, UiField, UiInput, UiLink, UiList,
    UiListRow, UiNavItem, UiQuote, UiResultLine, UiSegmented, UiSkeleton, UiSpinner, UiSplitButton,
    UiStatusLine, UiSwitch, UiText, UiTextarea,
    ChatHookModalHost, HookNavEditor, HookPromptHelp, HookToolEditor, HookVersionsModal,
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
      source:                '',
      savedSource:           '',
      savedVersion:          1,
      chatTitle:             '',
      savedChatTitle:        '',
      chatDescription:       '',
      savedChatDescription:  '',
      chatContext:           '',
      savedChatContext:      '',
      chatInjectAuto:        true,
      savedChatInjectAuto:   true,
      otherChatContextBytes: 0,
      sampleArgsText:        '{}',
      sampleArgsParsed:      {},
      sampleArgsError:       '',
      sampleDataOpen:        !isNarrow(),
      viewMode:              'both',
      saving:                false,
      savedJustNow:          false,
      saveMessage:           '',
      saveError:             '',
      fieldErrors:           {},
      externalVersion:       0,
      previewing:            false,
      previewTimer:          null,
      previewComponent:      null,
      previewConversation:   null,
      previewApi:            null,
      previewSampleArgs:     {},
      previewStyleEl:        null,
      previewActions:        [],
      previewModal:          null,
      previewModalResolver:  null,
      previewNav:            null,
      previewUnstable:       false,
      previewMountError:     '',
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
      if (this.source !== this.savedSource) {
        return true;
      }
      if (this.isChat) {
        return this.chatTitle !== this.savedChatTitle
          || this.chatDescription !== this.savedChatDescription
          || this.chatContext !== this.savedChatContext
          || this.chatInjectAuto !== this.savedChatInjectAuto;
      }

      return false;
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

    isChat() {
      return this.hook?.kind === 'chat';
    },

    isTool() {
      return this.hook?.kind === 'tool';
    },

    chatSigilChip() {
      return chatHookSigilChip(this.hook?.sigil || this.hook?.id || '');
    },

    chatBudget() {
      const ownBytes = this.chatInjectAuto ? utf8ByteLength(this.chatContext) : 0;

      return chatContextBudgetStatus({
        context:    this.chatContext,
        totalBytes: this.otherChatContextBytes + ownBytes,
      });
    },

    canSave() {
      if (this.saving || (!this.isDirty && !this.hasConflict)) {
        return false;
      }
      if (this.isChat && this.chatBudget.overHookLimit) {
        return false;
      }

      return true;
    },

    previewTurn() {
      return Object.freeze({
        key:    'preview',
        at:     new Date().toISOString(),
        latest: true,
      });
    },

    lastPreviewAction() {
      return this.previewActions.length > 0 ? this.previewActions[0] : null;
    },

    lastPreviewActionSummary() {
      const action = this.lastPreviewAction;

      if (!action) {
        return '';
      }
      const n = Array.isArray(action.attachments) ? action.attachments.length : 0;

      if (action.kind === 'upload') {
        return n === 1 ? 'Preview captured 1 uploaded file:' : `Preview captured ${ n } uploaded files:`;
      }
      if (n > 0) {
        return `Preview captured a reply (${ n } ${ n === 1 ? 'attachment' : 'attachments' }):`;
      }

      return 'Preview captured a reply:';
    },

    lastPreviewActionQuote() {
      const action = this.lastPreviewAction;

      if (!action) {
        return '';
      }
      const parts = [];

      if (action.text) {
        parts.push(action.text);
      }
      if (Array.isArray(action.attachments) && action.attachments.length > 0) {
        const files = action.attachments.map((a) => `${ a.filename } (${ formatContextKiB(a.size) } KiB)`).join(', ');

        parts.push(`Attachments: ${ files }`);
      }

      return parts.join('\n');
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

      if (this.isChat) {
        return [
          { k: 'Kind', v: 'Chat block', bare: true },
          { k: 'Block', v: this.chatSigilChip || this.hook.id, bare: true },
          { k: 'Agents', v: chatHookAgentsFact(this.chatInjectAuto ? 'auto' : 'manual'), bare: true },
          { k: 'Version', v: ver, bare: true },
        ];
      }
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
        return this.isChat ? 'Not saved. Test sends stay here.' : 'Not saved. Presses here are real.';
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

    sampleArgsText(next) {
      if (this.loading || !this.isChat) {
        return;
      }
      try {
        this.sampleArgsParsed = JSON.parse(String(next || '{}'));
        this.sampleArgsError = '';
        this.schedulePreview();
      } catch {
        this.sampleArgsError = 'Sample data is not valid JSON. Fix it to update the preview.';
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
    this.closePreviewModal(undefined);
    this.syncPreviewStyle('');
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

        const sigil = String(raw.sigil || meta.sigil || (kind === 'chat' ? this.hookId : ''));
        const description = String(raw.description || meta.description || '');
        const context = String(raw.context || meta.context || '');
        const injectContext = (raw.injectContext || meta.injectContext) === 'manual' ? 'manual' : 'auto';

        this.hook = {
          id:                  this.hookId,
          kind,
          title:               String(raw.title || meta.title || this.hookId),
          path:                String(raw.path || meta.path || ''),
          sigil,
          description,
          context,
          injectContext,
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
        this.chatTitle = this.hook.title;
        this.savedChatTitle = this.hook.title;
        this.chatDescription = description;
        this.savedChatDescription = description;
        this.chatContext = context;
        this.savedChatContext = context;
        this.chatInjectAuto = injectContext !== 'manual';
        this.savedChatInjectAuto = this.chatInjectAuto;

        if (kind === 'chat') {
          const tplId = (sigil === 'mock-review' || this.hookId === 'mock-review' || src.includes('MockReviewBlock'))
            ? 'mock-review'
            : 'basic-card';
          const matchedTpl = getChatHookTemplate(tplId);
          const initArgs = matchedTpl?.sampleArgs || {};

          this.sampleArgsParsed = initArgs;
          this.sampleArgsText = JSON.stringify(initArgs, null, 2);
          this.sampleArgsError = '';
          this.previewActions = [];
          this.sampleDataOpen = !this.narrow;
          getMyHooksContext().then((ctx) => {
            const total = Number(ctx?.bytes || 0);
            const ownSaved = this.savedChatInjectAuto ? utf8ByteLength(this.savedChatContext) : 0;

            this.otherChatContextBytes = Math.max(0, total - ownSaved);
          }).catch(() => undefined);
        }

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

    syncPreviewStyle(css) {
      if (typeof document === 'undefined' || !document.head) {
        return;
      }
      const text = String(css || '').trim();

      if (!text) {
        if (this.previewStyleEl && this.previewStyleEl.parentNode) {
          this.previewStyleEl.parentNode.removeChild(this.previewStyleEl);
        }
        this.previewStyleEl = null;

        return;
      }
      if (!this.previewStyleEl) {
        const el = document.createElement('style');

        el.setAttribute('data-hook-preview-style', this.hookId || 'preview');
        document.head.appendChild(el);
        this.previewStyleEl = el;
      }
      this.previewStyleEl.textContent = text;
    },

    openPreviewModal(modal) {
      if (this.previewModalResolver) {
        const prev = this.previewModalResolver;

        this.previewModalResolver = null;
        prev(undefined);
      }

      return new Promise((resolve) => {
        this.previewModalResolver = resolve;
        this.previewModal = modal ? markRaw(modal) : null;
      });
    },

    closePreviewModal(result) {
      const resolve = this.previewModalResolver;

      this.previewModalResolver = null;
      this.previewModal = null;
      if (resolve) {
        resolve(result);
      }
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
        settings:        settingsSource.settings || {},
        workspace:       this.workspaceParam || undefined,
        rancherStore:    this.$store,
        sampleArgs:      this.isChat ? this.sampleArgsParsed : undefined,
        onPreviewAction: this.isChat
          ? (action) => {
            this.previewActions = [action, ...this.previewActions.slice(0, 4)];
          }
          : undefined,
        onPreviewModal: this.isChat
          ? (modal) => this.openPreviewModal(modal)
          : undefined,
        onError: (err) => {
          this.previewMountError = err?.message || String(err);
        },
      });

      this.previewing = false;
      this.previewUnstable = Boolean(res.unstable);
      this.problems = res.problems || [];
      if (res.ok) {
        this.syncPreviewStyle(res.scopedCss || '');
        if (res.component) {
          this.previewComponent = markRaw(res.component);
        }
        if (this.isChat) {
          this.previewConversation = res.previewConversation ? markRaw(res.previewConversation) : null;
          this.previewApi = res.previewApi ? markRaw(res.previewApi) : null;
          this.previewSampleArgs = res.sampleArgs !== undefined ? res.sampleArgs : this.sampleArgsParsed;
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
      if (!this.hook || !this.canSave) {
        return;
      }
      this.saving = true;
      this.saveError = '';
      this.saveMessage = '';
      this.fieldErrors = {};
      try {
        const nextTitle = this.isChat
          ? String(this.chatTitle || this.hook.title || this.hook.id).trim()
          : this.hook.title;
        const payload = {
          kind:       this.hook.kind,
          title:      nextTitle,
          path:       this.hook.path,
          apiVersion: this.hook.apiVersion || 1,
          source:     this.source,
          savedBy:    'editor',
          ...(this.isChat ? {
            sigil:         this.hook.sigil || this.hook.id,
            description:   this.chatDescription,
            context:       this.chatContext,
            injectContext: this.chatInjectAuto ? 'auto' : 'manual',
          } : {}),
        };
        const res = await saveSingleHook(this.hook.id, payload);
        const nextVer = Number(res?.version || this.savedVersion + 1);
        const nextMeta = res?.meta && typeof res.meta === 'object' ? res.meta : {};

        this.savedSource = this.source;
        this.savedVersion = nextVer;
        this.externalVersion = 0;
        if (this.isChat) {
          this.chatTitle = nextTitle;
          this.savedChatTitle = nextTitle;
          this.savedChatDescription = this.chatDescription;
          this.savedChatContext = this.chatContext;
          this.savedChatInjectAuto = this.chatInjectAuto;
        }
        this.hook = {
          ...this.hook,
          title:    String(nextMeta.title || res?.title || nextTitle),
          version:  nextVer,
          source:   this.source,
          unstable: this.previewUnstable,
          ...(this.isChat ? {
            sigil:         String(nextMeta.sigil || this.hook.sigil || this.hook.id),
            description:   this.chatDescription,
            context:       this.chatContext,
            injectContext: this.chatInjectAuto ? 'auto' : 'manual',
          } : {}),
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
        if (this.isChat) {
          this.chatTitle = this.savedChatTitle;
          this.chatDescription = this.savedChatDescription;
          this.chatContext = this.savedChatContext;
          this.chatInjectAuto = this.savedChatInjectAuto;
        }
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
        :face-disabled="!canSave"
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

          <Section
            v-if="isChat"
            title="Agent instructions"
            boxed
            data-testid="dev-hook-edit-agent-instructions"
          >
            <Stack gap="3">
              <Row
                gap="3"
                align="center"
                wrap
              >
                <UiSwitch
                  v-model="chatInjectAuto"
                  label="Tell my agents about this block automatically"
                  data-testid="dev-hook-edit-chat-inject"
                />
                <UiText
                  size="xs"
                  :tone="chatBudget.overHookLimit ? 'error' : 'muted'"
                  data-testid="dev-hook-edit-chat-budget"
                >
                  {{ chatBudget.summaryText }}
                </UiText>
              </Row>

              <UiStatusLine
                v-if="chatBudget.overHookLimit"
                state="error"
                data-testid="dev-hook-edit-chat-budget-error"
              >
                {{ chatBudget.hookErrorText }}
              </UiStatusLine>

              <UiStatusLine
                v-else-if="chatBudget.overTotalBudget"
                state="warn"
                data-testid="dev-hook-edit-chat-budget-warn"
              >
                {{ chatBudget.totalWarnText }}
              </UiStatusLine>

              <UiField label="Title">
                <UiInput
                  v-model="chatTitle"
                  aria-label="Title"
                  data-testid="dev-hook-edit-chat-title"
                />
              </UiField>

              <UiField
                label="Short description"
                hint="Shown in your hooks list and to your agents (up to 200 characters)."
              >
                <UiInput
                  v-model="chatDescription"
                  aria-label="Short description"
                  data-testid="dev-hook-edit-chat-description"
                />
              </UiField>

              <UiField
                label="When to use it and expected data"
                :hint="`Tell your agent when to emit ${ chatSigilChip || 'this block' } and what JSON fields to pass.`"
              >
                <UiTextarea
                  v-model="chatContext"
                  :rows="5"
                  aria-label="When to use it and expected data"
                  data-testid="dev-hook-edit-chat-context"
                />
              </UiField>
            </Stack>
          </Section>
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

              <template v-if="isChat">
                <UiDisclosure
                  v-model:open="sampleDataOpen"
                  data-testid="dev-hook-edit-sample-disclosure"
                >
                  <template #summary>
                    Sample block data (JSON)
                  </template>
                  <Stack gap="2">
                    <UiCodeEditor
                      v-model="sampleArgsText"
                      language="json"
                      min-height="140px"
                      aria-label="Sample block data"
                      data-testid="dev-hook-edit-sample-json"
                    />
                    <UiResultLine
                      v-if="sampleArgsError"
                      tone="error"
                      data-testid="dev-hook-edit-sample-error"
                    >
                      {{ sampleArgsError }}
                    </UiResultLine>
                  </Stack>
                </UiDisclosure>
                <Divider />
              </template>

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

              <Box
                v-else-if="isChat && previewComponent"
                :data-hook-scope="`preview-${ hook.id }`"
                data-testid="dev-hook-edit-chat-preview"
              >
                <component
                  :is="previewComponent"
                  :args="previewSampleArgs"
                  :raw="sampleArgsText"
                  :streaming="false"
                  :turn="previewTurn"
                  :conversation="previewConversation"
                  :api="previewApi"
                />
              </Box>

              <component
                :is="previewComponent"
                v-else-if="previewComponent"
              />

              <UiStatusLine
                v-if="isChat && lastPreviewAction"
                state="ok"
                data-testid="dev-hook-edit-preview-capture"
              >
                {{ lastPreviewActionSummary }}
                <template
                  v-if="lastPreviewActionQuote"
                  #quote
                >
                  <UiQuote>{{ lastPreviewActionQuote }}</UiQuote>
                </template>
              </UiStatusLine>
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

        <Section
          v-if="isChat"
          title="Agent instructions"
          boxed
          data-testid="dev-hook-edit-agent-instructions"
        >
          <Stack gap="3">
            <Row
              gap="3"
              align="center"
              wrap
            >
              <UiSwitch
                v-model="chatInjectAuto"
                label="Tell my agents about this block automatically"
                data-testid="dev-hook-edit-chat-inject"
              />
              <UiText
                size="xs"
                :tone="chatBudget.overHookLimit ? 'error' : 'muted'"
                data-testid="dev-hook-edit-chat-budget"
              >
                {{ chatBudget.summaryText }}
              </UiText>
            </Row>

            <UiStatusLine
              v-if="chatBudget.overHookLimit"
              state="error"
              data-testid="dev-hook-edit-chat-budget-error"
            >
              {{ chatBudget.hookErrorText }}
            </UiStatusLine>

            <UiStatusLine
              v-else-if="chatBudget.overTotalBudget"
              state="warn"
              data-testid="dev-hook-edit-chat-budget-warn"
            >
              {{ chatBudget.totalWarnText }}
            </UiStatusLine>

            <UiField label="Title">
              <UiInput
                v-model="chatTitle"
                aria-label="Title"
                data-testid="dev-hook-edit-chat-title"
              />
            </UiField>

            <UiField
              label="Short description"
              hint="Shown in your hooks list and to your agents (up to 200 characters)."
            >
              <UiInput
                v-model="chatDescription"
                aria-label="Short description"
                data-testid="dev-hook-edit-chat-description"
              />
            </UiField>

            <UiField
              label="When to use it and expected data"
              :hint="`Tell your agent when to emit ${ chatSigilChip || 'this block' } and what JSON fields to pass.`"
            >
              <UiTextarea
                v-model="chatContext"
                :rows="5"
                aria-label="When to use it and expected data"
                data-testid="dev-hook-edit-chat-context"
              />
            </UiField>
          </Stack>
        </Section>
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

          <template v-if="isChat">
            <UiDisclosure
              v-model:open="sampleDataOpen"
              data-testid="dev-hook-edit-sample-disclosure"
            >
              <template #summary>
                Sample block data (JSON)
              </template>
              <Stack gap="2">
                <UiCodeEditor
                  v-model="sampleArgsText"
                  language="json"
                  min-height="140px"
                  aria-label="Sample block data"
                  data-testid="dev-hook-edit-sample-json"
                />
                <UiResultLine
                  v-if="sampleArgsError"
                  tone="error"
                  data-testid="dev-hook-edit-sample-error"
                >
                  {{ sampleArgsError }}
                </UiResultLine>
              </Stack>
            </UiDisclosure>
            <Divider />
          </template>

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

          <Box
            v-else-if="isChat && previewComponent"
            :data-hook-scope="`preview-${ hook.id }`"
            data-testid="dev-hook-edit-chat-preview"
          >
            <component
              :is="previewComponent"
              :args="previewSampleArgs"
              :raw="sampleArgsText"
              :streaming="false"
              :turn="previewTurn"
              :conversation="previewConversation"
              :api="previewApi"
            />
          </Box>

          <component
            :is="previewComponent"
            v-else-if="previewComponent"
          />

          <UiStatusLine
            v-if="isChat && lastPreviewAction"
            state="ok"
            data-testid="dev-hook-edit-preview-capture"
          >
            {{ lastPreviewActionSummary }}
            <template
              v-if="lastPreviewActionQuote"
              #quote
            >
              <UiQuote>{{ lastPreviewActionQuote }}</UiQuote>
            </template>
          </UiStatusLine>
        </Stack>
      </Card>
    </Stack>

    <ChatHookModalHost
      :modal="previewModal"
      @close="closePreviewModal"
    />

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
