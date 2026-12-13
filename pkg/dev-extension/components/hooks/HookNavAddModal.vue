<script>
// "Add to the bar" / "Add to the menu" modal (`reviews/phase3-plan-design.md` §2, `design.md` §5).
// Zero Cancel button (`N4`): header × and Escape close; footer holds one "Add" button.
import { STOCK_ROUTES } from '../../hooks/api-adapter';
import { hooksState } from '../../hooks/loader';
import { isValidNavTarget } from '../../hooks/nav-yaml.mjs';
import { isProtectedHookPath, normalizeHookPath } from '../../hooks/page-lookup.mjs';
import { hookDisplayTitle } from '../../hooks/ui-state.mjs';
import { NarrowMixin } from '../../design/narrow';
import {
  Stack, UiButton, UiCombobox, UiField, UiInput, UiModal, UiResultLine, UiText,
} from '../../ui';

function slugId(label, target) {
  const base = String(label || target || 'link')
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  return base || 'custom-link';
}

export default {
  name: 'HookNavAddModal',

  components: {
    Stack, UiButton, UiCombobox, UiField, UiInput, UiModal, UiResultLine, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** Which nav surface the entry is added to: `'bar'` or `'menu'`. */
    section: {
      type:      String,
      default:   'bar',
      validator: (v) => ['bar', 'menu'].includes(v),
    },

    /** Existing entry ids in that section so generated ids stay unique. */
    existingIds: {
      type:    Array,
      default: () => [],
    },
  },

  emits: ['close', 'add'],

  data() {
    return {
      hooksState,
      name:   '',
      goesTo: '',
    };
  },

  computed: {
    title() {
      return this.section === 'menu' ? 'Add to the menu' : 'Add to the bar';
    },

    whatLine() {
      return this.section === 'menu'
        ? 'A new entry in your Workbench menu.'
        : 'A new entry in your bar.';
    },

    destinationOptions() {
      const customPages = (this.hooksState.hooks || [])
        .filter((h) => h.kind === 'page' && h.path)
        .map((h) => ({
          value:  normalizeHookPath(h.path),
          label:  hookDisplayTitle(h),
          detail: `Your pages · /${ normalizeHookPath(h.path) }`,
        }));
      const stockPages = Object.values(STOCK_ROUTES)
        .filter((r) => !isProtectedHookPath(r.path))
        .map((r) => ({
          value:  normalizeHookPath(r.path),
          label:  r.title,
          detail: `Workbench's pages · /${ normalizeHookPath(r.path) }`,
        }));

      return [...customPages, ...stockPages];
    },

    trimmedTarget() {
      return String(this.goesTo || '').trim();
    },

    isExternal() {
      return this.trimmedTarget.startsWith('https://');
    },

    targetValid() {
      return Boolean(this.trimmedTarget) && isValidNavTarget(this.trimmedTarget);
    },

    canAdd() {
      return Boolean(String(this.name || '').trim()) && this.targetValid;
    },
  },

  methods: {
    onSelectDestination(opt) {
      if (!this.name.trim() && opt?.label) {
        this.name = opt.label;
      }
    },

    submit() {
      if (!this.canAdd) {
        return;
      }
      const label = String(this.name || '').trim();
      const to = this.trimmedTarget;
      const used = new Set(this.existingIds || []);
      let id = slugId(label, to);
      let n = 2;

      while (used.has(id)) {
        id = `${ slugId(label, to) }-${ n++ }`;
      }

      this.$emit('add', { id, label, to });
    },
  },
};
</script>

<template>
  <UiModal
    :title="title"
    width="sm"
    testid="dev-hook-nav-add-modal"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <Stack gap="1">
        <UiText size="sm">
          {{ whatLine }}
        </UiText>
        <UiText
          size="sm"
          tone="muted"
        >
          It takes you to one of your pages, one of Workbench's, or a site, which opens in a new tab.
        </UiText>
      </Stack>

      <UiField
        label="Name"
        required
      >
        <UiInput
          v-model="name"
          placeholder="Reports"
          aria-label="Name"
          data-testid="dev-hook-nav-add-name"
        />
      </UiField>

      <UiField
        label="Goes to"
        required
      >
        <UiCombobox
          v-model="goesTo"
          :options="destinationOptions"
          placeholder="reports or https://..."
          aria-label="Goes to"
          input-test-id="dev-hook-nav-add-to"
          @select="onSelectDestination"
        />
      </UiField>

      <UiResultLine
        v-if="trimmedTarget && !targetValid"
        tone="error"
        data-testid="dev-hook-nav-add-error"
      >
        Use a page from the list or an address starting with https://.
      </UiResultLine>
      <UiResultLine
        v-else-if="isExternal && targetValid"
        tone="secondary"
        data-testid="dev-hook-nav-add-external"
      >
        Opens in a new tab.
      </UiResultLine>
    </Stack>

    <template #footer>
      <UiButton
        variant="primary"
        :block="narrow"
        :disabled="!canAdd"
        data-testid="dev-hook-nav-add-submit"
        @click="submit"
      >
        Add
      </UiButton>
    </template>
  </UiModal>
</template>
