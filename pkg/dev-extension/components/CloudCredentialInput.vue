<script>
/**
 * One Rancher cloud credential picker for Settings' ArrayList: typeahead input with a filtered
 * dropdown of cloud credentials already defined on the system.
 */
export default {
  name: 'CloudCredentialInput',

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
  },

  mounted() {
    if (!this.value) {
      this.$nextTick(() => this.$refs.input?.focus());
    }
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
      } else if (event.key === 'Escape' && this.open) {
        event.stopPropagation();
        this.open = false;
      }
    },
  },
};
</script>

<template>
  <div
    class="cred-pick"
    data-testid="cloud-credential-input"
  >
    <div class="cred-pick__wrap">
      <input
        ref="input"
        :value="query"
        type="text"
        autocomplete="off"
        spellcheck="false"
        role="combobox"
        :aria-expanded="open && suggestions.length > 0"
        aria-autocomplete="list"
        :placeholder="placeholder"
        :aria-label="ariaLabel"
        class="cred-pick__input"
        @focus="open = true"
        @blur="onBlur"
        @input="onInput"
        @keydown="onKey"
      >
      <span
        v-if="selectedDriver && !open"
        class="cred-pick__badge"
      >{{ selectedDriver }}</span>
    </div>
    <ul
      v-if="open && suggestions.length"
      class="cred-pick__list"
      role="listbox"
    >
      <li
        v-for="(cred, idx) in suggestions"
        :key="cred.id"
        role="option"
        :aria-selected="cred.id === value"
        class="cred-pick__item"
        :class="{ 'cred-pick__item--active': idx === active || cred.id === value }"
        @mousedown.prevent="pick(cred)"
      >
        <span class="cred-pick__name">{{ cred.name }}</span>
        <span class="cred-pick__driver">{{ cred.driver }}</span>
      </li>
    </ul>
  </div>
</template>

<style lang="scss" scoped>
.cred-pick {
  position: relative;
  width:    100%;

  &__wrap {
    position:    relative;
    display:     flex;
    align-items: center;
  }

  &__input {
    width:         100%;
    padding-right: 96px;
  }

  &__badge {
    position:       absolute;
    right:          10px;
    font-size:      11px;
    color:          var(--muted);
    pointer-events: none;
  }

  &__list {
    position:      absolute;
    top:           calc(100% + 4px);
    left:          0;
    right:         0;
    z-index:       var(--dev-z-popover, 1400);
    max-height:    220px;
    overflow-y:    auto;
    margin:        0;
    padding:       4px 0;
    list-style:    none;
    background:    var(--dropdown-bg, var(--box-bg));
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    box-shadow:    0 8px 24px rgba(0, 0, 0, 0.28);
  }

  &__item {
    display:         flex;
    align-items:     center;
    justify-content: space-between;
    gap:             var(--dev-space-3);
    padding:         7px 10px;
    font-size:       13px;
    color:           var(--body-text);
    cursor:          pointer;

    &:hover,
    &--active {
      background: color-mix(in srgb, var(--dev-accent) 16%, transparent);
      color:      var(--dev-accent);
    }
  }

  &__name {
    font-weight: 500;
    min-width:   0;
    overflow:    hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__driver {
    flex:      0 0 auto;
    font-size: 11px;
    color:     var(--muted);
  }
}
</style>
