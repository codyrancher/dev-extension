<script>
/**
 * One GitHub login, typed or picked: an input with suggestions under it.
 *
 * The suggestions are the repository's collaborators first (collaboratorIdentities - who a team is
 * usually made of, filtered as you type) and then, from two characters on, a search of all of
 * GitHub for whoever they do not cover. Picking one is a click or the arrows and Enter; typing a
 * login and leaving is as good, because a teammate does not have to be anybody's collaborator.
 */
import { collaboratorIdentities, searchGithubUsers } from '../github';
import {
  Box, Card, Row, Spacer, Stack, UiBadge, UiIcon, UiInput, UiSpinner, UiText,
} from '../ui';
import { openSuggestions } from './layers';

const SHOWN = 8;

export default {
  name: 'GithubLoginInput',

  components: {
    Box, Card, Row, Spacer, Stack, UiBadge, UiIcon, UiInput, UiSpinner, UiText,
  },

  props: {
    value: {
      type:    String,
      default: '',
    },
    /** Logins chosen elsewhere in the same list, left out of the suggestions. */
    exclude: {
      type:    Array,
      default: () => [],
    },
    placeholder: {
      type:    String,
      default: 'GitHub login',
    },
    ariaLabel: {
      type:    String,
      default: 'GitHub login',
    },
  },

  emits: ['update:value'],

  data() {
    return {
      query:     this.value || '',
      open:      false,
      active:    -1,
      pool:      [],
      remote:    [],
      searching: false,
      timer:     null,
      asked:     '',
    };
  },

  computed: {
    suggestions() {
      const q = this.query.trim().replace(/^@/, '').toLowerCase();
      const taken = new Set(this.exclude.map((l) => String(l || '').toLowerCase()).filter((l) => l && l !== q));
      const fits = (i) => !taken.has(i.login.toLowerCase()) && (!q || i.login.toLowerCase().includes(q));
      const local = this.pool.filter(fits)
        .sort((a, b) => Number(!a.login.toLowerCase().startsWith(q)) - Number(!b.login.toLowerCase().startsWith(q)) || a.login.localeCompare(b.login));
      const known = new Set(local.map((i) => i.login.toLowerCase()));
      const more = this.remote.filter((i) => fits(i) && !known.has(i.login.toLowerCase()));

      return [...local, ...more].slice(0, SHOWN);
    },

    /** Whether the list is up: what Escape puts away before it reaches the dialog. */
    showing() {
      return this.open && (this.suggestions.length > 0 || this.searching);
    },
  },

  watch: {
    value(v) {
      if ((v || '') !== this.query) {
        this.query = v || '';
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
    collaboratorIdentities().then((list) => {
      this.pool = list;
    });
    // A row just added is empty, and is where the person is about to type.
    if (!this.value) {
      this.$nextTick(() => this.$refs.input?.focus());
    }
  },

  beforeUnmount() {
    clearTimeout(this.timer);
    this.closeLayer?.();
  },

  methods: {
    onInput(event) {
      this.query = event.target.value;
      this.open = true;
      this.active = -1;
      this.$emit('update:value', this.query.trim().replace(/^@/, ''));
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.search(), 300);
    },

    async search() {
      const q = this.query.trim().replace(/^@/, '');

      // The collaborators cover it, or there is too little to look for.
      if (q.length < 2 || q === this.asked || this.suggestions.length >= SHOWN) {
        return;
      }
      this.asked = q;
      this.searching = true;
      try {
        const found = await searchGithubUsers(q);

        if (this.asked === q) {
          this.remote = found;
        }
      } finally {
        this.searching = false;
      }
    },

    pick(identity) {
      this.query = identity.login;
      this.open = false;
      this.active = -1;
      this.$emit('update:value', identity.login);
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

    focus() {
      this.$refs.input?.focus();
    },
  },
};
</script>

<template>
  <Stack
    gap="1"
    data-testid="github-login-input"
  >
    <UiInput
      ref="input"
      :model-value="query"
      :aria-label="ariaLabel"
      :placeholder="placeholder"
      @update:model-value="onInput({ target: { value: $event } })"
      @focusin="open = true"
      @focusout="open = false"
      @keydown="onKey"
    />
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
          v-for="(identity, i) in suggestions"
          :key="identity.login"
          as="div"
          row
          interactive
          :selected="i === active"
          pad="2"
          gap="2"
          role="option"
          :aria-selected="i === active"
          data-testid="github-login-option"
          @mousedown.prevent="pick(identity)"
          @mouseenter="active = i"
        >
          <Row
            gap="2"
            align="center"
            fill
          >
            <UiIcon
              name="icon-user"
              size="sm"
              tone="muted"
            />
            <UiText
              weight="medium"
              truncate
            >
              {{ identity.login }}
            </UiText>
            <Spacer />
            <UiBadge
              v-if="identity.from === 'collaborator'"
              tone="muted"
              size="xs"
            >
              collaborator
            </UiBadge>
          </Row>
        </Card>
        <Box
          v-if="searching"
          pad="2"
        >
          <UiSpinner
            size="sm"
            label="Looking on GitHub…"
          />
        </Box>
      </Stack>
    </Box>
  </Stack>
</template>
