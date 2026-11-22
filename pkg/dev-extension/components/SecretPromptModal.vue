<script>
// On-demand credential modal: asks for just the token(s) a tool or tab needs right when it is used,
// saving directly into the user's secret store so they never have to hunt through Settings.
import { Banner } from '@components/Banner';
import { LabeledInput } from '@components/Form/LabeledInput';
import { RcButton } from '@components/RcButton';
import DevModal from './DevModal.vue';
import { GLOBAL_SECRETS } from '../secrets';
import { saveSecrets } from '../api';
import { SECRET_SERVICES, closeSecretPrompt } from '../secret-prompt';

export default {
  name: 'SecretPromptModal',

  components: {
    Banner, LabeledInput, RcButton, DevModal,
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
  <DevModal
    :title="spec.title"
    width="520px"
    @close="cancel"
  >
    <div data-testid="secret-prompt-modal">
      <p class="secret-prompt__desc">
        {{ reason || spec.description }}
      </p>
      <a
        v-if="spec.tokenUrl"
        :href="spec.tokenUrl"
        target="_blank"
        rel="noopener noreferrer"
        class="secret-prompt__link"
        data-testid="secret-prompt-link"
      >
        {{ spec.tokenLinkLabel || 'Create token' }} <i class="icon icon-external-link" />
      </a>
      <Banner
        v-if="error"
        color="error"
        :label="error"
      />
      <div class="secret-prompt__fields">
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
      </div>
      <p class="secret-prompt__note">
        You can skip for now and connect anytime from this page or in <strong>Settings</strong>.
      </p>
    </div>
    <template #footer>
      <RcButton
        variant="primary"
        size="small"
        :disabled="!canSave || saving"
        data-testid="secret-prompt-save"
        @click="save"
      >
        {{ saving ? 'Saving…' : 'Save & continue' }}
      </RcButton>
      <RcButton
        variant="secondary"
        size="small"
        data-testid="secret-prompt-cancel"
        @click="cancel"
      >
        Not now
      </RcButton>
    </template>
  </DevModal>
</template>

<style lang="scss" scoped>
.secret-prompt {
  &__desc {
    margin:      0 0 var(--dev-space-3);
    font-size:   13px;
    line-height: 1.45;
    color:       var(--muted);
  }

  &__link {
    display:         inline-block;
    margin-bottom:   var(--dev-space-3);
    font-size:       12px;
    color:           var(--dev-accent);
    text-decoration: none;

    &:hover { text-decoration: underline; }
  }

  &__fields {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-3);
  }

  &__note {
    margin:      var(--dev-space-3) 0 0;
    font-size:   12px;
    line-height: 1.4;
    color:       var(--muted);
  }
}
</style>
