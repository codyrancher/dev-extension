<script>
// On-demand credential modal: asks for just the token(s) a tool or tab needs right when it is used,
// saving directly into the user's secret store so they never have to hunt through Settings.
import { LabeledInput } from '@components/Form/LabeledInput';
import {
  Stack, UiBanner, UiButton, UiIcon, UiLink, UiModal, UiText,
} from '../ui';
import { GLOBAL_SECRETS } from '../secrets';
import { saveSecrets } from '../api';
import { SECRET_SERVICES, closeSecretPrompt } from '../secret-prompt';

export default {
  name: 'SecretPromptModal',

  components: {
    LabeledInput, Stack, UiBanner, UiButton, UiIcon, UiLink, UiModal, UiText,
  },

  props: {
    serviceId: { type: String, required: true },
    reason:    { type: String, default: '' },
  },

  data() {
    return {
      values: {},
      saving: false,
      error:  '',
    };
  },

  computed: {
    spec() {
      return SECRET_SERVICES[this.serviceId] || {
        id:          this.serviceId,
        title:       'Credentials required',
        description: 'Enter the credentials needed for this tool.',
        keys:        [],
      };
    },

    fields() {
      return this.spec.keys
        .map((key) => GLOBAL_SECRETS.find((s) => s.key === key))
        .filter(Boolean);
    },

    canSave() {
      return this.fields.some((f) => String(this.values[f.key] || '').trim().length > 0);
    },
  },

  methods: {
    updateField(key, val) {
      this.values = { ...this.values, [key]: val };
    },

    cancel() {
      closeSecretPrompt(false);
    },

    async save() {
      if (!this.canSave || this.saving) {
        return;
      }
      this.saving = true;
      this.error = '';
      try {
        const patch = {};

        for (const f of this.fields) {
          const v = String(this.values[f.key] || '').trim();

          if (v) {
            patch[f.key] = v;
          }
        }
        await saveSecrets(patch);
        closeSecretPrompt(true);
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.saving = false;
      }
    },
  },
};
</script>

<template>
  <UiModal
    :title="spec.title"
    width="520px"
    @close="cancel"
  >
    <Stack
      gap="3"
      data-testid="secret-prompt-modal"
    >
      <UiText
        as="p"
        tone="muted"
      >
        {{ reason || spec.description }}
      </UiText>
      <UiLink
        v-if="spec.tokenUrl"
        :href="spec.tokenUrl"
        external
        data-testid="secret-prompt-link"
      >
        {{ spec.tokenLinkLabel || 'Create token' }} <UiIcon
          name="icon-external-link"
          size="xs"
        />
      </UiLink>
      <UiBanner
        v-if="error"
        color="error"
        :label="error"
      />
      <Stack gap="3">
        <LabeledInput
          v-for="field in fields"
          :key="field.key"
          :value="values[field.key] || ''"
          :label="field.label"
          :type="field.multiline ? 'multiline' : 'password'"
          :placeholder="(spec.placeholders && spec.placeholders[field.key]) || `Enter ${ field.label.toLowerCase() }`"
          :data-testid="`secret-prompt-input-${ field.key }`"
          @update:value="(v) => updateField(field.key, v)"
        />
      </Stack>
      <UiText
        as="p"
        size="sm"
        tone="muted"
      >
        You can skip for now and connect anytime from this page or in <UiText weight="bold">Settings</UiText>.
      </UiText>
    </Stack>
    <template #footer>
      <UiButton
        variant="primary"
        size="small"
        :disabled="!canSave || saving"
        data-testid="secret-prompt-save"
        @click="save"
      >
        {{ saving ? 'Saving…' : 'Save & continue' }}
      </UiButton>
      <UiButton
        variant="secondary"
        size="small"
        data-testid="secret-prompt-cancel"
        @click="cancel"
      >
        Not now
      </UiButton>
    </template>
  </UiModal>
</template>
