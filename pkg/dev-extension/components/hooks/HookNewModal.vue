<script>
// New hook modal (`design.md` §3.4, `W-10`, `LH5.2`).
// Supports `page` (replace stock or add new), `tool` (container tool hook), and `module` (shared code).
// Zero Cancel button (`N4`): header × and Escape close; footer holds one UiSplitButton.
import { isAdminUser } from '@shell/store/type-map';
import { currentUserId, getHookStockSource } from '../../api';
import { STOCK_ROUTES } from '../../hooks/api-adapter';
import {
  hooksState,
  saveSingleHook,
  openHooksWorkspaceFor,
  isReplacingStockPath,
} from '../../hooks/loader';
import { isProtectedHookPath, normalizeHookPath } from '../../hooks/page-lookup.mjs';
import { isNavYaml, parseNavYaml, serializeNavYaml } from '../../hooks/nav-yaml.mjs';
import {
  DEFAULT_TOOL_IMAGES,
  TOOL_NAME_RE,
  checkUserToolsAccess,
  toolStarterYaml,
} from '../../hooks/tool-yaml.mjs';
import {
  CHAT_HOOK_SIGIL_RE,
  chatHookStarter,
  hookStarterTemplate,
} from '../../hooks/ui-state.mjs';
import { settingsSource } from '../../settings-source';
import {
  Stack, UiCheckbox, UiCombobox, UiField, UiInput, UiModal, UiRadioGroup, UiResultLine,
  UiSplitButton, UiText, UiTextarea,
} from '../../ui';

const PATH_RE = /^[a-z0-9:_-]+(?:\/[a-z0-9:_-]+)*$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

function titleFromPath(p) {
  const seg = String(p || '').split('/').filter(Boolean).pop() || 'Custom Page';

  return seg
    .replace(/^:/, '')
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function idFromPath(p) {
  return String(p || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63) || 'custom-page';
}

function nextUniqueSigil(base, existingSet) {
  if (!existingSet.has(base)) {
    return base;
  }
  for (let i = 2; i < 100; i++) {
    const candidate = `${ base }-${ i }`;

    if (candidate.length <= 32 && !existingSet.has(candidate)) {
      return candidate;
    }
  }

  return base;
}

export default {
  name: 'HookNewModal',

  components: {
    Stack, UiCheckbox, UiCombobox, UiField, UiInput, UiModal, UiRadioGroup, UiResultLine,
    UiSplitButton, UiText, UiTextarea,
  },

  props: {
    /** Optional initial kind (`page` | `chat` | `tool` | `module`). */
    initialKind: {
      type:    String,
      default: 'page',
    },

    /** Optional initial page path (e.g. `my-work` from empty-state starter tile). */
    initialPath: {
      type:    String,
      default: '',
    },

    /** Optional initial chat block template (`basic-card` | `mock-review`). */
    initialTemplate: {
      type:    String,
      default: '',
    },
  },

  emits: ['close', 'created'],

  data() {
    const startPath = normalizeHookPath(this.initialPath);
    const initKind = ['chat', 'module', 'tool'].includes(this.initialKind) ? this.initialKind : 'page';
    const initChatTemplate = this.initialTemplate === 'mock-review' ? 'mock-review' : 'basic-card';

    return {
      hooksState,
      settingsSource,
      userId:          '',
      kind:            initKind,
      address:         startPath,
      startFrom:       'parts',
      addToBar:        true,
      barLabel:        startPath ? titleFromPath(startPath) : '',
      barLabelEdited:  false,
      chatTemplate:    initChatTemplate,
      chatSigil:       '',
      chatTitle:       '',
      chatTitleEdited: false,
      chatDescription: '',
      chatContext:     '',
      chatInjectAuto:  true,
      toolName:        '',
      moduleName:      '',
      request:         '',
      busy:            false,
      submitError:     '',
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

    canAddTools() {
      return checkUserToolsAccess(this.settingsSource.settings, {
        admin:  this.admin,
        userId: this.userId,
        owner:  this.hooksState.lastOwner,
      }).allowed;
    },

    kindOptions() {
      return [
        { value: 'page', label: 'A page' },
        { value: 'chat', label: 'A chat block' },
        {
          value:    'tool',
          label:    this.canAddTools ? 'A tool' : 'A tool (an administrator has not let you add tools)',
          disabled: !this.canAddTools,
        },
        { value: 'module', label: 'Shared code for your other hooks' },
      ];
    },

    chatTemplateOptions() {
      return [
        { value: 'basic-card', label: 'Blank chat block' },
        { value: 'mock-review', label: 'Mock review & annotate (review image mocks and draw feedback)' },
      ];
    },

    existingSigils() {
      return new Set(
        (this.hooksState.hooks || [])
          .filter((h) => h.kind === 'chat')
          .map((h) => String(h.sigil || h.id || '').trim())
          .filter(Boolean),
      );
    },

    chatSigilHint() {
      const sample = String(this.chatSigil || '').trim() || 'mock-review';

      return `Agents trigger it with a \`\`\`workbench:${ sample } code block. Lowercase letters, digits and dashes, up to 32.`;
    },

    stockPageOptions() {
      return Object.values(STOCK_ROUTES)
        .filter((r) => !isProtectedHookPath(r.path))
        .map((r) => ({
          value:  normalizeHookPath(r.path),
          label:  r.title,
          detail: `/${ normalizeHookPath(r.path) }`,
        }));
    },

    normalizedAddress() {
      return normalizeHookPath(this.address);
    },

    matchedStockPage() {
      if (!this.normalizedAddress) {
        return null;
      }

      return this.stockPageOptions.find((o) => o.value === this.normalizedAddress) || null;
    },

    isReplacing() {
      return Boolean(this.normalizedAddress && (this.matchedStockPage || isReplacingStockPath(this.normalizedAddress)));
    },

    startFromOptions() {
      const pageLabel = this.matchedStockPage?.label || titleFromPath(this.normalizedAddress);

      return [
        { value: 'parts', label: 'A new page from Workbench\'s parts (keeps working across releases)' },
        { value: 'stock-copy', label: `A copy of Workbench's ${ pageLabel } (unstable: it uses Workbench's own modules)` },
      ];
    },

    navHook() {
      return (this.hooksState.hooks || []).find((h) => h.kind === 'nav') || null;
    },

    navIsCodeForm() {
      return Boolean(this.navHook && !isNavYaml(this.navHook.source));
    },

    existingPaths() {
      return new Set(
        (this.hooksState.hooks || [])
          .filter((h) => h.kind === 'page' && h.path)
          .map((h) => normalizeHookPath(h.path)),
      );
    },

    existingIds() {
      return new Set((this.hooksState.hooks || []).map((h) => h.id));
    },

    validationError() {
      if (this.kind === 'page') {
        const p = this.normalizedAddress;

        if (!p) {
          return '';
        }
        if (isProtectedHookPath(p)) {
          return 'Hooks and Setup are always Workbench\'s own, so they cannot be replaced.';
        }
        if (p.includes('..') || p.includes('//') || !PATH_RE.test(p)) {
          return 'Use lowercase letters, digits, dashes and slashes.';
        }
        if (this.existingPaths.has(p)) {
          return `You already have a hook at ${ p }. Edit it from the list.`;
        }

        return '';
      }

      if (this.kind === 'chat') {
        const sigil = String(this.chatSigil || '').trim();

        if (!sigil) {
          return '';
        }
        if (!CHAT_HOOK_SIGIL_RE.test(sigil)) {
          return 'Start with a lowercase letter, then use lowercase letters, digits and dashes, up to 32.';
        }
        if (this.existingSigils.has(sigil)) {
          return `You already have a chat block named ${ sigil }. Edit it from the list.`;
        }
        if (this.existingIds.has(sigil)) {
          return `You already have a hook named ${ sigil }. Edit it from the list.`;
        }

        return '';
      }

      if (this.kind === 'tool') {
        const name = String(this.toolName || '').trim();

        if (!name) {
          return '';
        }
        if (!TOOL_NAME_RE.test(name)) {
          return 'Use lowercase letters, digits and dashes, up to 20.';
        }
        const existingTool = (this.hooksState.hooks || []).some((h) => h.kind === 'tool' && (h.id === name || h.toolName === name));

        if (existingTool) {
          return `You already have a tool called ${ name }.`;
        }
        if (this.existingIds.has(name)) {
          return `You already have a hook named ${ name }. Edit it from the list.`;
        }

        return '';
      }

      const name = String(this.moduleName || '').trim();

      if (!name) {
        return '';
      }
      if (!ID_RE.test(name)) {
        return 'Use lowercase letters, digits and dashes.';
      }
      if (this.existingIds.has(name)) {
        return `You already have a hook named ${ name }. Edit it from the list.`;
      }

      return '';
    },

    addressHint() {
      if (!this.normalizedAddress || this.validationError) {
        return '';
      }
      if (this.isReplacing) {
        const name = this.matchedStockPage?.label || titleFromPath(this.normalizedAddress);

        return `Replaces Workbench's ${ name }, for you.`;
      }

      return `A new page at /dashboard/dev/c/_/${ this.normalizedAddress }.`;
    },

    canSubmit() {
      if (this.busy || this.validationError) {
        return false;
      }
      if (this.kind === 'chat') {
        return Boolean(String(this.chatSigil || '').trim() && String(this.chatTitle || '').trim());
      }
      if (this.kind === 'tool') {
        return this.canAddTools && Boolean(String(this.toolName || '').trim());
      }

      return this.kind === 'page'
        ? Boolean(this.normalizedAddress)
        : Boolean(String(this.moduleName || '').trim());
    },

    hasRequest() {
      return Boolean(String(this.request || '').trim());
    },

    footerFaceLabel() {
      return this.hasRequest ? 'Ask your agent' : 'Open in the editor';
    },

    footerOptions() {
      return this.hasRequest
        ? [
          { id: 'ask-agent', label: 'Ask your agent' },
          { id: 'open-editor', label: 'Open in the editor' },
        ]
        : [
          { id: 'open-editor', label: 'Open in the editor' },
          { id: 'ask-agent', label: 'Ask your agent' },
        ];
    },
  },

  watch: {
    normalizedAddress(next) {
      if (!this.barLabelEdited) {
        this.barLabel = next ? titleFromPath(next) : '';
      }
    },

    chatTemplate(next) {
      if (this.kind === 'chat') {
        this.applyChatTemplate(next);
      }
    },

    chatSigil(next) {
      if (!this.chatTitleEdited) {
        const trimmed = String(next || '').trim();

        this.chatTitle = trimmed ? titleFromPath(trimmed) : '';
      }
    },
  },

  mounted() {
    currentUserId().then((id) => {
      this.userId = id || '';
    }).catch(() => undefined);
    if (this.kind === 'chat' && this.chatTemplate === 'mock-review') {
      this.applyChatTemplate('mock-review');
    }
  },

  methods: {
    applyChatTemplate(tplId) {
      if (tplId === 'mock-review') {
        const starter = chatHookStarter('mock-review');
        const taken = new Set([...this.existingSigils, ...this.existingIds]);

        this.chatTitleEdited = true;
        this.chatSigil = nextUniqueSigil(starter.sigil, taken);
        this.chatTitle = starter.title;
        this.chatDescription = starter.description;
        this.chatContext = starter.context;

        return;
      }
      const starter = chatHookStarter('mock-review');

      if (!this.chatSigil || this.chatSigil === starter.sigil || this.chatSigil.startsWith(`${ starter.sigil }-`)) {
        this.chatSigil = '';
        this.chatTitle = '';
        this.chatTitleEdited = false;
        this.chatDescription = '';
        this.chatContext = '';
      }
    },

    onChatTitleInput(val) {
      this.chatTitle = val;
      this.chatTitleEdited = Boolean(String(val || '').trim());
    },

    onBarLabelInput(val) {
      this.barLabel = val;
      this.barLabelEdited = true;
    },

    async addPageToBarIfRequested(id, path, label) {
      if (this.kind !== 'page' || this.isReplacing || !this.addToBar || this.navIsCodeForm) {
        return;
      }
      const entryLabel = String(label || titleFromPath(path)).trim();

      if (!entryLabel) {
        return;
      }
      const current = this.navHook;
      let model = { apiVersion: 1, bar: [], menu: null };

      if (current && isNavYaml(current.source)) {
        const parsed = parseNavYaml(current.source);

        if (parsed.ok) {
          model = {
            apiVersion: 1,
            bar:        Array.isArray(parsed.bar) ? [...parsed.bar] : [],
            menu:       Array.isArray(parsed.menu) ? [...parsed.menu] : null,
          };
        }
      }
      if (!model.bar.some((e) => e.id === id)) {
        model.bar.push({ id, label: entryLabel, to: path });
      }
      const yaml = serializeNavYaml(model);

      await saveSingleHook('nav', {
        kind:    'nav',
        title:   'Bar and menu',
        source:  yaml,
        savedBy: 'editor',
      });
    },

    async onPick(actionId) {
      if (!this.canSubmit) {
        return;
      }
      this.busy = true;
      this.submitError = '';
      try {
        const isPage = this.kind === 'page';
        const isChat = this.kind === 'chat';
        const isTool = this.kind === 'tool';

        if (isChat) {
          const starter = chatHookStarter(this.chatTemplate);
          const sigil = String(this.chatSigil || '').trim();
          const title = String(this.chatTitle || titleFromPath(sigil)).trim();
          const description = String(this.chatDescription || starter.description || '').trim();
          const rawContext = String(this.chatContext || starter.context || '');
          const context = starter.sigil && sigil !== starter.sigil
            ? rawContext.replaceAll(`workbench:${ starter.sigil }`, `workbench:${ sigil }`)
            : rawContext;

          await saveSingleHook(sigil, {
            kind:          'chat',
            sigil,
            title,
            description,
            context,
            injectContext: this.chatInjectAuto ? 'auto' : 'manual',
            apiVersion:    1,
            source:        starter.source,
            savedBy:       'editor',
          });

          if (actionId === 'ask-agent') {
            await openHooksWorkspaceFor(sigil).catch(() => undefined);
            this.$emit('close');

            return;
          }

          this.$emit('created', { id: sigil, kind: 'chat', path: '' });

          return;
        }

        const path = isPage ? this.normalizedAddress : '';
        const id = isPage
          ? idFromPath(path)
          : isTool
            ? String(this.toolName || '').trim()
            : String(this.moduleName || '').trim();
        const title = isPage
          ? (this.matchedStockPage?.label || titleFromPath(path))
          : isTool
            ? titleFromPath(id)
            : id;
        let stockSource = '';

        if (isPage && this.isReplacing && this.startFrom === 'stock-copy') {
          try {
            const res = await getHookStockSource(path);

            stockSource = typeof res?.source === 'string' ? res.source : '';
          } catch {
            stockSource = '';
          }
        }

        let source = '';

        if (isTool) {
          const allowed = Array.isArray(this.settingsSource.settings?.hooksToolsImages) && this.settingsSource.settings.hooksToolsImages.length > 0
            ? this.settingsSource.settings.hooksToolsImages
            : DEFAULT_TOOL_IMAGES;
          const prefix = String(allowed[0] || 'quay.io').replace(/\/+$/, '');
          const starterImage = prefix === 'quay.io' ? 'quay.io/jupyter/base-notebook:latest' : `${ prefix }/tool:latest`;

          source = toolStarterYaml({ name: id, label: title, image: starterImage });
        } else {
          source = hookStarterTemplate({
            kind:        this.kind,
            id,
            title,
            path,
            replaces:    isPage && this.isReplacing,
            startFrom:   this.startFrom,
            stockSource,
          });
        }

        await saveSingleHook(id, {
          kind:          this.kind,
          title,
          path,
          source,
          originallyNew: isPage && !this.isReplacing,
          savedBy:       'editor',
        });

        await this.addPageToBarIfRequested(id, path, this.barLabel);

        if (actionId === 'ask-agent') {
          await openHooksWorkspaceFor(id).catch(() => undefined);
          this.$emit('close');

          return;
        }

        this.$emit('created', { id, kind: this.kind, path });
      } catch (err) {
        this.submitError = err instanceof Error ? err.message : String(err);
      } finally {
        this.busy = false;
      }
    },
  },
};
</script>

<template>
  <UiModal
    title="New hook"
    width="sm"
    :dismissible="!busy"
    testid="dev-hook-new-modal"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <Stack gap="1">
        <UiText size="sm">
          A new hook: a page, a chat block, a tool, or shared code.
        </UiText>
        <UiText
          size="sm"
          tone="muted"
        >
          It changes only your own Workbench, and shows in your tabs a few seconds after you save it.
        </UiText>
      </Stack>

      <UiField label="What it is">
        <UiRadioGroup
          v-model="kind"
          :options="kindOptions"
          data-testid="dev-hook-new-kind"
        />
      </UiField>

      <template v-if="kind === 'page'">
        <UiField
          label="Address"
          :hint="addressHint"
          required
        >
          <UiCombobox
            v-model="address"
            :options="stockPageOptions"
            placeholder="my-work or reports"
            aria-label="Address"
            input-test-id="dev-hook-new-address"
          />
        </UiField>

        <UiResultLine
          v-if="validationError"
          tone="error"
          data-testid="dev-hook-new-validation"
        >
          {{ validationError }}
        </UiResultLine>

        <UiField
          v-if="isReplacing && !validationError"
          label="Start from"
        >
          <UiRadioGroup
            v-model="startFrom"
            :options="startFromOptions"
            data-testid="dev-hook-new-start-from"
          />
        </UiField>

        <Stack
          v-if="normalizedAddress && !isReplacing && !validationError"
          gap="2"
        >
          <UiCheckbox
            v-model="addToBar"
            label="Add it to the bar as"
            :disabled="navIsCodeForm"
            data-testid="dev-hook-new-add-to-bar"
          />
          <UiInput
            v-if="addToBar && !navIsCodeForm"
            :model-value="barLabel"
            placeholder="Reports"
            aria-label="Bar label"
            data-testid="dev-hook-new-bar-label"
            @update:model-value="onBarLabelInput"
          />
          <UiText
            v-if="navIsCodeForm"
            size="xs"
            tone="muted"
          >
            Your bar is written as code: add the entry there.
          </UiText>
        </Stack>
      </template>

      <template v-else-if="kind === 'chat'">
        <UiField label="Start from">
          <UiRadioGroup
            v-model="chatTemplate"
            :options="chatTemplateOptions"
            data-testid="dev-hook-new-chat-template"
          />
        </UiField>

        <UiField
          label="Block name"
          :hint="chatSigilHint"
          required
        >
          <UiInput
            v-model="chatSigil"
            placeholder="mock-review"
            aria-label="Block name"
            data-testid="dev-hook-new-chat-sigil"
          />
        </UiField>

        <UiResultLine
          v-if="validationError"
          tone="error"
          data-testid="dev-hook-new-validation"
        >
          {{ validationError }}
        </UiResultLine>

        <UiField
          label="Title"
          required
        >
          <UiInput
            :model-value="chatTitle"
            placeholder="Mock review & annotate"
            aria-label="Title"
            data-testid="dev-hook-new-chat-title"
            @update:model-value="onChatTitleInput"
          />
        </UiField>

        <Stack gap="1">
          <UiCheckbox
            v-model="chatInjectAuto"
            label="Tell my agents about this block automatically"
            data-testid="dev-hook-new-chat-inject"
          />
          <UiText
            size="xs"
            tone="muted"
          >
            Includes its name and instructions in new conversations so your agent knows when to use it.
          </UiText>
        </Stack>
      </template>

      <template v-else-if="kind === 'tool'">
        <UiField
          label="Name"
          :hint="`Agents start it with tools start u-${ toolName || 'notebook' }. Lowercase letters, digits and dashes, up to 20.`"
          required
        >
          <UiInput
            v-model="toolName"
            placeholder="notebook"
            aria-label="Name"
            data-testid="dev-hook-new-tool-name"
          />
        </UiField>

        <UiResultLine
          v-if="validationError"
          tone="error"
          data-testid="dev-hook-new-validation"
        >
          {{ validationError }}
        </UiResultLine>
      </template>

      <template v-else>
        <UiField
          label="Name"
          :hint="moduleName ? `Your other hooks import it as ./${ moduleName }.` : 'Your other hooks import it as ./<name>.'"
          required
        >
          <UiInput
            v-model="moduleName"
            placeholder="format"
            aria-label="Name"
            data-testid="dev-hook-new-module-name"
          />
        </UiField>

        <UiResultLine
          v-if="validationError"
          tone="error"
          data-testid="dev-hook-new-validation"
        >
          {{ validationError }}
        </UiResultLine>
      </template>

      <UiField
        label="What should it do?"
        hint="For your agent. Leave it empty to write it yourself."
      >
        <UiTextarea
          v-model="request"
          :rows="3"
          placeholder="Optional"
          aria-label="What should it do?"
          data-testid="dev-hook-new-request"
        />
      </UiField>

      <UiResultLine
        v-if="submitError"
        tone="error"
      >
        {{ submitError }}
      </UiResultLine>
    </Stack>

    <template #footer>
      <UiSplitButton
        variant="primary"
        :options="footerOptions"
        :disabled="!canSubmit"
        :busy="busy"
        :label="footerFaceLabel"
        testid="dev-hook-new-submit"
        @pick="onPick"
      >
        {{ footerFaceLabel }}
      </UiSplitButton>
    </template>
  </UiModal>
</template>
