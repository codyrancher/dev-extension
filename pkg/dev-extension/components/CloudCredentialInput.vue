<script>
/**
 * One Rancher cloud credential picker for Settings' ArrayList: typeahead input with a filtered
 * dropdown of cloud credentials already defined on the system.
 */
import {
  Box, Card, Row, Stack, UiBadge, UiInput, UiText,
} from '../ui';
import { openSuggestions } from './layers';

export default {
  name: 'CloudCredentialInput',

  components: {
    Box, Card, Row, Stack, UiBadge, UiInput, UiText,
  },

  props: {
    /** Selected credential id (e.g. `cc-abc12`). */
    value: {
      type:    String,
      default: '',
    },
    /** Available credentials on the system: `{ id, name, driver }[]`. */
    options: {
      type:    Array,
      default: () => [],
    },
    /** Credential ids already chosen in other rows of the ArrayList. */
    exclude: {
      type:    Array,
      default: () => [],
    },
    placeholder: {
      type:    String,
      default: 'Select a cloud credential…',
    },
    ariaLabel: {
      type:    String,
      default: 'Cloud credential',
    },
  },

  emits: ['update:value'],

  data() {
    return {
      query:  this.labelFor(this.value),
      open:   false,
      active: -1,
    };
  },

  computed: {
    suggestions() {
      const q = this.query.trim().toLowerCase();
      const taken = new Set(this.exclude.filter((id) => id && id !== this.value));

      return this.options
        .filter((c) => !taken.has(c.id))
        .filter((c) => !q || c.name.toLowerCase().includes(q) || c.driver.toLowerCase().includes(q) || c.id.toLowerCase().includes(q))
        .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)) || a.name.localeCompare(b.name));
    },

    /** Whether the list is up: what Escape puts away before it reaches the dialog. */
    showing() {
      return this.open && this.suggestions.length > 0;
    },

    selectedDriver() {
      return this.options.find((c) => c.id === this.value)?.driver || '';
    },
  },

  watch: {
    value(v) {
      this.query = this.labelFor(v);
    },
    options() {
      if (this.value && !this.open) {
        this.query = this.labelFor(this.value);
      }
    },
    showing(up) {
      this.closeLayer?.();
      this.closeLayer = up ? openSuggestions(() => {
        this.open = false;
      }) : null;
    },
  },

  mounted() {
    if (!this.value) {
      this.$nextTick(() => this.$refs.input?.focus());
    }
  },

  beforeUnmount() {
    this.closeLayer?.();
  },

  methods: {
    labelFor(id) {
      if (!id) {
        return '';
      }

      return this.options.find((c) => c.id === id)?.name || id;
    },

    onInput(event) {
      this.query = event.target.value;
      this.open = true;
      this.active = -1;
      const exact = this.options.find((c) => c.name.toLowerCase() === this.query.trim().toLowerCase() || c.id === this.query.trim());

      this.$emit('update:value', exact ? exact.id : '');
    },

    pick(cred) {
      this.query = cred.name;
      this.open = false;
      this.active = -1;
      this.$emit('update:value', cred.id);
    },

    onBlur() {
      setTimeout(() => {
        this.open = false;
        this.query = this.labelFor(this.value);
      }, 150);
    },

    onKey(event) {
      const n = this.suggestions.length;

      if (event.key === 'ArrowDown' && n) {
        event.preventDefault();
        this.open = true;
        this.active = (this.active + 1) % n;
      } else if (event.key === 'ArrowUp' && n) {
        event.preventDefault();
        this.active = this.active <= 0 ? n - 1 : this.active - 1;
      } else if (event.key === 'Enter' && this.open && this.active >= 0 && this.suggestions[this.active]) {
        event.preventDefault();
        this.pick(this.suggestions[this.active]);
      }
    },
  },
};
</script>

<template>
  <Stack
    gap="1"
    data-testid="cloud-credential-input"
  >
    <Row
      gap="2"
      align="center"
    >
      <UiInput
        ref="input"
        :model-value="query"
        :placeholder="placeholder"
        :aria-label="ariaLabel"
        @update:model-value="onInput({ target: { value: $event } })"
        @focusin="open = true"
        @focusout="onBlur"
        @keydown="onKey"
      />
      <UiBadge
        v-if="selectedDriver && !open"
        tone="muted"
        size="xs"
      >
        {{ selectedDriver }}
      </UiBadge>
    </Row>
    <Box
      v-if="showing"
      tone="surface"
      bordered
      radius="ctl"
      scroll="y"
      role="listbox"
    >
      <Stack gap="1">
        <Card
          v-for="(cred, idx) in suggestions"
          :key="cred.id"
          as="div"
          row
          interactive
          :selected="idx === active || cred.id === value"
          pad="2"
          gap="2"
          role="option"
          :aria-selected="cred.id === value"
          @mousedown.prevent="pick(cred)"
        >
          <Row
            justify="between"
            align="center"
            gap="2"
            fill
          >
            <UiText
              weight="medium"
              truncate
            >
              {{ cred.name }}
            </UiText>
            <UiText
              size="xs"
              tone="muted"
            >
              {{ cred.driver }}
            </UiText>
          </Row>
        </Card>
      </Stack>
    </Box>
  </Stack>
</template>
