<script>
// Tool hook editor (`design.md` §6.2, `LH5.2`).
// Lazy-loaded inside the `hooks-editor` chunk via `HookEditPage.vue`.
// Supports `Form` | `YAML` editing, live image-prefix checking against `hooksToolsImages`,
// always-visible `"Not for secrets"` hints (`T-12`), enabled workspace storage option
// (Designer Guardrail #2), inline `422` field errors, and `"Limits on this Rancher"` dock / mobile disclosure.
import { settingsSource } from '../../settings-source';
import {
  DEFAULT_TOOL_IMAGES,
  DEFAULT_TOOL_LIMITS,
  checkToolImageAllowed,
  parseToolYamlToModel,
  serializeToolModelToYaml,
} from '../../hooks/tool-yaml.mjs';
import {
  Card, Grid, SplitLayout, Stack, UiCodeEditor, UiDisclosure, UiFacts, UiField,
  UiInput, UiRadioGroup, UiResultLine, UiSegmented, UiText, UiTextarea,
} from '../../ui';

export default {
  name: 'HookToolEditor',

  components: {
    Card, Grid, SplitLayout, Stack, UiCodeEditor, UiDisclosure, UiFacts, UiField,
    UiInput, UiRadioGroup, UiResultLine, UiSegmented, UiText, UiTextarea,
  },

  props: {
    modelValue: {
      type:    String,
      default: '',
    },

    viewMode: {
      type:    String,
      default: 'form',
    },

    hookId: {
      type:    String,
      default: '',
    },

    saved: {
      type:    Boolean,
      default: true,
    },

    narrow: {
      type:    Boolean,
      default: false,
    },

    fieldErrors: {
      type:    Object,
      default: () => ({}),
    },
  },

  emits: ['update:modelValue', 'save'],

  data() {
    return {
      settingsSource,
      limitsOpen: false,
      form:       parseToolYamlToModel(this.modelValue, this.hookId),
    };
  },

  computed: {
    allowedImages() {
      const list = this.settingsSource.settings?.hooksToolsImages;

      return Array.isArray(list) && list.length > 0 ? list : [...DEFAULT_TOOL_IMAGES];
    },

    limits() {
      const l = this.settingsSource.settings?.hooksToolsLimits;

      if (l && typeof l === 'object') {
        return {
          cpu:           l.cpu ?? DEFAULT_TOOL_LIMITS.cpu,
          memory:        l.memory || DEFAULT_TOOL_LIMITS.memory,
          maxRunning:    l.maxRunning ?? DEFAULT_TOOL_LIMITS.maxRunning,
          maxLeaseHours: l.maxLeaseHours ?? DEFAULT_TOOL_LIMITS.maxLeaseHours,
        };
      }

      return { ...DEFAULT_TOOL_LIMITS };
    },

    maxLeaseMinutes() {
      return Math.max(5, Math.round(Number(this.limits.maxLeaseHours || 8) * 60));
    },

    nameHint() {
      if (this.saved) {
        return 'The name cannot change once saved.';
      }
      const n = String(this.form.name || '').trim() || 'notebook';

      return `Agents start it with tools start u-${ n }. Lowercase letters, digits and dashes, up to 20.`;
    },

    imageCheck() {
      const img = String(this.form.image || '').trim();

      if (!img) {
        return null;
      }

      return checkToolImageAllowed(img, this.allowedImages);
    },

    schemeOptions() {
      return [
        { id: 'http', label: 'http' },
        { id: 'https', label: 'https' },
      ];
    },

    storageOptions() {
      return [
        { value: 'scratch', label: 'Scratch space: empty at each start, up to 10 GiB' },
        { value: 'workspace', label: 'This workspace\'s files' },
      ];
    },

    limitsRows() {
      const hours = Number(this.limits.maxLeaseHours || 8);

      return [
        { k: 'Each tool', v: `up to ${ this.limits.cpu } CPUs and ${ this.limits.memory }` },
        { k: 'At once', v: `${ this.limits.maxRunning } of your tools` },
        { k: 'Runs for', v: `up to ${ hours } ${ hours === 1 ? 'hour' : 'hours' }` },
        { k: 'Images from', v: this.allowedImages.join(', ') },
      ];
    },

    envFieldError() {
      const errs = this.fieldErrors || {};

      if (errs.env) {
        return errs.env;
      }
      for (const [k, v] of Object.entries(errs)) {
        if (k.startsWith('env.') && v) {
          return String(v);
        }
      }

      return '';
    },
  },

  watch: {
    modelValue(next) {
      if (this.viewMode === 'yaml' || next !== serializeToolModelToYaml(this.form)) {
        this.form = parseToolYamlToModel(next, this.hookId);
      }
    },

    viewMode(next) {
      if (next === 'form') {
        this.form = parseToolYamlToModel(this.modelValue, this.hookId);
      }
    },
  },

  methods: {
    fieldError(key) {
      return String(this.fieldErrors?.[key] || '');
    },

    updateField(key, value) {
      this.form = { ...this.form, [key]: value };
      this.$emit('update:modelValue', serializeToolModelToYaml(this.form));
    },

    onYamlInput(val) {
      this.$emit('update:modelValue', val);
    },
  },
};
</script>

<template>
  <Stack
    gap="4"
    data-testid="dev-hook-tool-editor"
  >
    <UiDisclosure
      v-if="narrow"
      v-model:open="limitsOpen"
      row
      data-testid="dev-hook-tool-limits-mobile"
    >
      <template #summary>
        Limits on this Rancher
      </template>
      <Stack gap="3">
        <UiFacts :rows="limitsRows" />
        <UiText
          size="xs"
          tone="muted"
        >
          A tool runs without special rights: no privileges, no files from the node, no secrets.
        </UiText>
      </Stack>
    </UiDisclosure>

    <SplitLayout
      v-if="!narrow"
      side-at="end"
      side-width="320px"
      gap="4"
    >
      <Stack
        v-if="viewMode === 'form'"
        gap="4"
        data-testid="dev-hook-tool-form"
      >
        <UiField
          label="Name"
          :hint="nameHint"
          :error="fieldError('name')"
          required
        >
          <UiInput
            :model-value="form.name"
            :disabled="saved"
            placeholder="notebook"
            aria-label="Name"
            data-testid="dev-hook-tool-name"
            @update:model-value="(v) => updateField('name', v)"
          />
        </UiField>

        <UiField
          label="Label"
          hint="Its name on the Tools page."
          :error="fieldError('label')"
          required
        >
          <UiInput
            :model-value="form.label"
            placeholder="Notebook server"
            aria-label="Label"
            data-testid="dev-hook-tool-label"
            @update:model-value="(v) => updateField('label', v)"
          />
        </UiField>

        <UiField
          label="What it is for"
          hint="One line, shown under its name."
          :error="fieldError('what')"
        >
          <UiInput
            :model-value="form.what"
            placeholder="Jupyter for trying out data"
            aria-label="What it is for"
            data-testid="dev-hook-tool-what"
            @update:model-value="(v) => updateField('what', v)"
          />
        </UiField>

        <UiField
          label="Image"
          :error="fieldError('image')"
          required
        >
          <Stack gap="2">
            <UiInput
              :model-value="form.image"
              placeholder="quay.io/jupyter/base-notebook:latest"
              aria-label="Image"
              data-testid="dev-hook-tool-image"
              @update:model-value="(v) => updateField('image', v)"
            />
            <UiResultLine
              v-if="imageCheck"
              :tone="imageCheck.allowed ? 'done' : 'error'"
              data-testid="dev-hook-tool-image-check"
            >
              {{ imageCheck.allowed
                ? `${ imageCheck.matchedPrefix } is on this Rancher's list.`
                : `${ imageCheck.registry } is not on this Rancher's list. Ask an administrator to add it.` }}
            </UiResultLine>
          </Stack>
        </UiField>

        <UiField
          label="Command"
          hint="Leave it empty to use the image's own."
          :error="fieldError('command')"
        >
          <UiInput
            :model-value="form.commandText"
            placeholder="start-notebook.py"
            aria-label="Command"
            data-testid="dev-hook-tool-command"
            @update:model-value="(v) => updateField('commandText', v)"
          />
        </UiField>

        <UiField
          label="Arguments"
          hint="Separated by spaces."
          :error="fieldError('args')"
        >
          <UiInput
            :model-value="form.argsText"
            placeholder="--port=8888"
            aria-label="Arguments"
            data-testid="dev-hook-tool-args"
            @update:model-value="(v) => updateField('argsText', v)"
          />
        </UiField>

        <UiField
          label="Environment"
          :error="envFieldError"
        >
          <Stack gap="2">
            <UiTextarea
              :model-value="form.envText"
              :rows="3"
              placeholder="NAME=value"
              aria-label="Environment"
              data-testid="dev-hook-tool-env"
              @update:model-value="(v) => updateField('envText', v)"
            />
            <UiText
              size="xs"
              tone="muted"
              data-testid="dev-hook-tool-env-secrets-hint"
            >
              One NAME=value a line. Not for secrets.
            </UiText>
          </Stack>
        </UiField>

        <Grid
          cols="2"
          gap="4"
        >
          <UiField
            label="Port"
            hint="Where it listens."
            :error="fieldError('port')"
            required
          >
            <UiInput
              :model-value="form.port"
              placeholder="8888"
              aria-label="Port"
              data-testid="dev-hook-tool-port"
              @update:model-value="(v) => updateField('port', v)"
            />
          </UiField>

          <UiField
            label="Address"
            :error="fieldError('scheme')"
          >
            <UiSegmented
              :model-value="form.scheme"
              :options="schemeOptions"
              label="Address scheme"
              testid="dev-hook-tool-scheme"
              @update:model-value="(v) => updateField('scheme', v)"
            />
          </UiField>
        </Grid>

        <UiField
          label="Storage"
          :error="fieldError('mounts')"
        >
          <UiRadioGroup
            :model-value="form.storage"
            :options="storageOptions"
            data-testid="dev-hook-tool-storage"
            @update:model-value="(v) => updateField('storage', v)"
          />
        </UiField>

        <Grid
          cols="4"
          gap="4"
        >
          <UiField
            label="CPUs"
            :hint="`Up to ${ limits.cpu }.`"
            :error="fieldError('resources.cpu')"
          >
            <UiInput
              :model-value="form.cpu"
              placeholder="1"
              aria-label="CPUs"
              data-testid="dev-hook-tool-cpu"
              @update:model-value="(v) => updateField('cpu', v)"
            />
          </UiField>

          <UiField
            label="Memory"
            :hint="`Up to ${ limits.memory }, as 512Mi or 2Gi.`"
            :error="fieldError('resources.memory')"
          >
            <UiInput
              :model-value="form.memory"
              placeholder="1Gi"
              aria-label="Memory"
              data-testid="dev-hook-tool-memory"
              @update:model-value="(v) => updateField('memory', v)"
            />
          </UiField>

          <UiField
            label="Runs for"
            :hint="`Minutes before it stops by itself, 5 to ${ maxLeaseMinutes }.`"
            :error="fieldError('lease')"
          >
            <UiInput
              :model-value="form.lease"
              placeholder="90"
              aria-label="Runs for"
              data-testid="dev-hook-tool-lease"
              @update:model-value="(v) => updateField('lease', v)"
            />
          </UiField>

          <UiField
            label="Ready when"
            hint="A path that answers once it is ready, such as /api. Optional."
            :error="fieldError('ready')"
          >
            <UiInput
              :model-value="form.ready"
              placeholder="/api"
              aria-label="Ready when"
              data-testid="dev-hook-tool-ready"
              @update:model-value="(v) => updateField('ready', v)"
            />
          </UiField>
        </Grid>
      </Stack>

      <Stack
        v-else
        gap="2"
        data-testid="dev-hook-tool-yaml"
      >
        <UiText
          size="xs"
          tone="muted"
          data-testid="dev-hook-tool-yaml-secrets-hint"
        >
          env is not for secrets.
        </UiText>
        <UiCodeEditor
          :model-value="modelValue"
          language="yaml"
          min-height="420px"
          aria-label="Tool YAML definition"
          data-testid="dev-hook-tool-code"
          @update:model-value="onYamlInput"
          @save="$emit('save')"
        />
      </Stack>

      <template #side>
        <Card data-testid="dev-hook-tool-limits">
          <Stack gap="3">
            <UiText weight="semibold">
              Limits on this Rancher
            </UiText>
            <UiFacts :rows="limitsRows" />
            <UiText
              size="xs"
              tone="muted"
            >
              A tool runs without special rights: no privileges, no files from the node, no secrets.
            </UiText>
          </Stack>
        </Card>
      </template>
    </SplitLayout>

    <template v-else>
      <Stack
        v-if="viewMode === 'form'"
        gap="4"
        data-testid="dev-hook-tool-form"
      >
        <UiField
          label="Name"
          :hint="nameHint"
          :error="fieldError('name')"
          required
        >
          <UiInput
            :model-value="form.name"
            :disabled="saved"
            placeholder="notebook"
            aria-label="Name"
            data-testid="dev-hook-tool-name"
            @update:model-value="(v) => updateField('name', v)"
          />
        </UiField>

        <UiField
          label="Label"
          hint="Its name on the Tools page."
          :error="fieldError('label')"
          required
        >
          <UiInput
            :model-value="form.label"
            placeholder="Notebook server"
            aria-label="Label"
            data-testid="dev-hook-tool-label"
            @update:model-value="(v) => updateField('label', v)"
          />
        </UiField>

        <UiField
          label="What it is for"
          hint="One line, shown under its name."
          :error="fieldError('what')"
        >
          <UiInput
            :model-value="form.what"
            placeholder="Jupyter for trying out data"
            aria-label="What it is for"
            data-testid="dev-hook-tool-what"
            @update:model-value="(v) => updateField('what', v)"
          />
        </UiField>

        <UiField
          label="Image"
          :error="fieldError('image')"
          required
        >
          <Stack gap="2">
            <UiInput
              :model-value="form.image"
              placeholder="quay.io/jupyter/base-notebook:latest"
              aria-label="Image"
              data-testid="dev-hook-tool-image"
              @update:model-value="(v) => updateField('image', v)"
            />
            <UiResultLine
              v-if="imageCheck"
              :tone="imageCheck.allowed ? 'done' : 'error'"
              data-testid="dev-hook-tool-image-check"
            >
              {{ imageCheck.allowed
                ? `${ imageCheck.matchedPrefix } is on this Rancher's list.`
                : `${ imageCheck.registry } is not on this Rancher's list. Ask an administrator to add it.` }}
            </UiResultLine>
          </Stack>
        </UiField>

        <UiField
          label="Command"
          hint="Leave it empty to use the image's own."
          :error="fieldError('command')"
        >
          <UiInput
            :model-value="form.commandText"
            placeholder="start-notebook.py"
            aria-label="Command"
            data-testid="dev-hook-tool-command"
            @update:model-value="(v) => updateField('commandText', v)"
          />
        </UiField>

        <UiField
          label="Arguments"
          hint="Separated by spaces."
          :error="fieldError('args')"
        >
          <UiInput
            :model-value="form.argsText"
            placeholder="--port=8888"
            aria-label="Arguments"
            data-testid="dev-hook-tool-args"
            @update:model-value="(v) => updateField('argsText', v)"
          />
        </UiField>

        <UiField
          label="Environment"
          :error="envFieldError"
        >
          <Stack gap="2">
            <UiTextarea
              :model-value="form.envText"
              :rows="3"
              placeholder="NAME=value"
              aria-label="Environment"
              data-testid="dev-hook-tool-env"
              @update:model-value="(v) => updateField('envText', v)"
            />
            <UiText
              size="xs"
              tone="muted"
              data-testid="dev-hook-tool-env-secrets-hint"
            >
              One NAME=value a line. Not for secrets.
            </UiText>
          </Stack>
        </UiField>

        <UiField
          label="Port"
          hint="Where it listens."
          :error="fieldError('port')"
          required
        >
          <UiInput
            :model-value="form.port"
            placeholder="8888"
            aria-label="Port"
            data-testid="dev-hook-tool-port"
            @update:model-value="(v) => updateField('port', v)"
          />
        </UiField>

        <UiField
          label="Address"
          :error="fieldError('scheme')"
        >
          <UiSegmented
            :model-value="form.scheme"
            :options="schemeOptions"
            label="Address scheme"
            testid="dev-hook-tool-scheme"
            @update:model-value="(v) => updateField('scheme', v)"
          />
        </UiField>

        <UiField
          label="Storage"
          :error="fieldError('mounts')"
        >
          <UiRadioGroup
            :model-value="form.storage"
            :options="storageOptions"
            data-testid="dev-hook-tool-storage"
            @update:model-value="(v) => updateField('storage', v)"
          />
        </UiField>

        <UiField
          label="CPUs"
          :hint="`Up to ${ limits.cpu }.`"
          :error="fieldError('resources.cpu')"
        >
          <UiInput
            :model-value="form.cpu"
            placeholder="1"
            aria-label="CPUs"
            data-testid="dev-hook-tool-cpu"
            @update:model-value="(v) => updateField('cpu', v)"
          />
        </UiField>

        <UiField
          label="Memory"
          :hint="`Up to ${ limits.memory }, as 512Mi or 2Gi.`"
          :error="fieldError('resources.memory')"
        >
          <UiInput
            :model-value="form.memory"
            placeholder="1Gi"
            aria-label="Memory"
            data-testid="dev-hook-tool-memory"
            @update:model-value="(v) => updateField('memory', v)"
          />
        </UiField>

        <UiField
          label="Runs for"
          :hint="`Minutes before it stops by itself, 5 to ${ maxLeaseMinutes }.`"
          :error="fieldError('lease')"
        >
          <UiInput
            :model-value="form.lease"
            placeholder="90"
            aria-label="Runs for"
            data-testid="dev-hook-tool-lease"
            @update:model-value="(v) => updateField('lease', v)"
          />
        </UiField>

        <UiField
          label="Ready when"
          hint="A path that answers once it is ready, such as /api. Optional."
          :error="fieldError('ready')"
        >
          <UiInput
            :model-value="form.ready"
            placeholder="/api"
            aria-label="Ready when"
            data-testid="dev-hook-tool-ready"
            @update:model-value="(v) => updateField('ready', v)"
          />
        </UiField>
      </Stack>

      <Stack
        v-else
        gap="2"
        data-testid="dev-hook-tool-yaml"
      >
        <UiText
          size="xs"
          tone="muted"
          data-testid="dev-hook-tool-yaml-secrets-hint"
        >
          env is not for secrets.
        </UiText>
        <UiCodeEditor
          :model-value="modelValue"
          language="yaml"
          min-height="360px"
          aria-label="Tool YAML definition"
          data-testid="dev-hook-tool-code"
          @update:model-value="onYamlInput"
          @save="$emit('save')"
        />
      </Stack>
    </template>
  </Stack>
</template>
