<script>
/**
 * The Assistant's ask (assistant-prompts.mjs, spec step 1): options - what the person wants to do, which of their
 * work, how long they have, how much thinking - that write an editable sentence, Ask, and the person's asks to reuse
 * (starred first). It only asks: the dock (AgentPanel) makes the conversation, with the Workbench's snapshot beside it.
 *
 * The person, 2026-12-02: "we click on suggested work, we receive like a modal that is mostly the prompt. Would be
 * easier if the prompt is suggested or has options." The design review of the first build (6/10) shaped this one:
 *   - each choice says how many cards it has to rank, and the ask opens on one that has some (defaultIntent);
 *   - once the person writes their own words, a choice keeps them: it changes only which cards go with the ask;
 *   - one label column, so the rows line up; "Catch up" and "Everything shown" for what they really are;
 *   - an ask on its way is said here ("ranking 22 Fleet cards · Quick") until its conversation is working.
 */
import {
  Box, Row, Spacer, Stack, UiButton, UiChip, UiHeading, UiIconButton, UiMenuItem, UiSpinner, UiText, UiTextarea,
} from '../../ui';
import { isNarrow } from '../../design/narrow';
import {
  ASSISTANT_INTENTS, ASSISTANT_SCOPES, ASSISTANT_TIMES, ASSISTANT_DEPTHS, ASSISTANT_DEFAULTS, composeAsk, defaultIntent,
} from '../../assistant-prompts.mjs';
import {
  readAsks, starAsk, forgetAsk, assistantLive,
} from '../../assistant';

/** The label column: the rows' choices start in one line. */
const LABEL_WIDTH = '64px';

export default {
  name: 'AssistantComposer',

  components: {
    Box, Row, Spacer, Stack, UiButton, UiChip, UiHeading, UiIconButton, UiMenuItem, UiSpinner, UiText, UiTextarea,
  },

  props: {
    /** The view the Workbench is narrowed to (its saved view's name), '' for none. */
    view: {
      type:    String,
      default: '',
    },
    /** Whether the Workbench is on the page, so its cards go with the ask. */
    withWorkbench: {
      type:    Boolean,
      default: false,
    },
    /** The Workbench's counts per choice, by scope (`{ view, all }`), or null with no Workbench on the page. */
    counts: {
      type:    Object,
      default: null,
    },
    /** The intent it was opened for, '' to open on one with cards. */
    intent: {
      type:    String,
      default: '',
    },
    /** A beat per opening: the options follow `intent` again. */
    opened: {
      type:    Number,
      default: 0,
    },
    busy: {
      type:    Boolean,
      default: false,
    },
    /** The ask on its way (AgentPanel): `{ text, cards, view, depth }`, until its conversation is working. */
    pending: {
      type:    Object,
      default: null,
    },
    error: {
      type:    String,
      default: '',
    },
    /**
     * The feed has something to read (design round 1, 2026-12-02): the ask is one line over it - its sentence, Change
     * and Ask - until the person opens its options, or comes by the Workbench's Suggested work (`opened`).
     */
    quiet: {
      type:    Boolean,
      default: false,
    },
    /** Something in the feed needs the person: the one-line ask's Ask steps back to secondary, so Answer leads. */
    pressing: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['ask', 'open-pending'],

  data() {
    return {
      picked: { ...ASSISTANT_DEFAULTS },
      text:   '',
      edited: false,
      asks:   readAsks(),
      LABEL_WIDTH,
      /** Seconds since the ask on its way was made, while it is. */
      waited:   0,
      /** Its options open over a feed (`quiet`): by Change, or by coming for it. */
      expanded: false,
    };
  },

  computed: {
    TIMES:  () => ASSISTANT_TIMES,
    DEPTHS: () => ASSISTANT_DEPTHS,
    /** Suggested work pressed (assistant.ts), read once. */
    wantsOptions() {
      return assistantLive.wantsOptions;
    },
    /** The options shown: always with nothing in the feed, else when opened for them. */
    full() {
      return !this.quiet || this.expanded;
    },
    scope() {
      return this.withWorkbench ? this.picked.scope : 'all';
    },
    /** The counts in the scope picked, or null. */
    here() {
      return this.counts?.[this.scope === 'view' ? 'view' : 'all'] || null;
    },
    intents() {
      return ASSISTANT_INTENTS.map((i) => ({ ...i, count: this.here ? this.here[i.id] ?? null : null, why: this.here?.why?.[i.id] || '' }));
    },
    /** The saved view by its name ("Fleet") or "This filter"; "All of Workbench" always. */
    scopes() {
      return ASSISTANT_SCOPES.map((s) => ({
        ...s,
        label: s.id === 'view' && this.view ? this.view : s.label,
        count: this.counts?.[s.id === 'view' ? 'view' : 'all']?.cards ?? null,
      })).filter((s) => s.id !== 'view' || this.withWorkbench);
    },
    composed() {
      return composeAsk({ ...this.picked, scope: this.scope, viewName: this.view });
    },
    /** What the ask runs on, said under the box. */
    depthSay() {
      return (ASSISTANT_DEPTHS.find((d) => d.id === this.picked.depth) || ASSISTANT_DEPTHS[0]).say;
    },
    /** What goes with the ask, said under the box. */
    withWhat() {
      if (!this.withWorkbench) {
        return 'Reads your work from GitHub';
      }
      const n = this.here?.cards;

      if (n === undefined || n === null) {
        return 'With the cards on your Workbench';
      }

      return `With your ${ n } ${ this.scope === 'view' && this.view ? `${ this.view } ` : '' }card${ n === 1 ? '' : 's' }`;
    },
  },

  watch: {
    /** An ask on its way: its seconds counted, as a sign it is moving. */
    pending: {
      handler(now) {
        clearInterval(this.ticking);
        this.waited = 0;
        if (now) {
          const at = now.at || Date.now();

          this.ticking = setInterval(() => {
            this.waited = Math.round((Date.now() - at) / 1000);
          }, 1000);
        }
      },
      immediate: true,
    },

    /** The options write the sentence until the person writes their own. */
    composed: {
      handler(now) {
        if (!this.edited) {
          this.text = now;
        }
      },
      immediate: true,
    },
    opened: {
      handler() {
        this.picked = { ...this.picked, intent: this.intent || defaultIntent(this.here) };
        this.asks = readAsks();
      },
      immediate: true,
    },
    /**
     * Came by Suggested work - with the dock open or mounting this fresh (round 2: a shut dock opened on the one line):
     * the options open, and on a desktop the cursor is in the ask (a phone keeps its keyboard down).
     */
    wantsOptions: {
      handler(now) {
        if (!now) {
          return;
        }
        assistantLive.wantsOptions = false;
        this.expanded = true;
        this.$nextTick(() => {
          this.$el?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
          if (!isNarrow()) {
            this.$el?.querySelector?.('textarea')?.focus?.({ preventScroll: true });
          }
        });
      },
      immediate: true,
    },
  },

  beforeUnmount() {
    clearInterval(this.ticking);
  },

  methods: {
    /** A choice: the options' words follow it, unless the person wrote their own, which it keeps. */
    pick(key, id) {
      this.picked = { ...this.picked, [key]: id };
      if (!this.edited) {
        this.text = this.composed;
      }
    },
    typed(text) {
      this.text = text;
      this.edited = text.trim() !== this.composed.trim();
    },
    reset() {
      this.edited = false;
      this.text = this.composed;
    },
    ask() {
      const text = this.text.trim();

      if (!text || this.busy) {
        return;
      }
      this.$emit('ask', {
        text, intent: this.picked.intent, scope: this.scope, time: this.picked.time, depth: this.picked.depth,
      });
    },
    /** An ask from before: its words and options back in the box, to change or send. */
    reuse(a) {
      this.picked = {
        intent: a.intent || this.picked.intent, scope: a.scope || this.picked.scope, time: a.time || this.picked.time, depth: a.depth || this.picked.depth,
      };
      this.text = a.text;
      this.edited = a.text.trim() !== this.composed.trim();
    },
    star(a) {
      this.asks = starAsk(a.text, !a.starred);
    },
    forget(a) {
      this.asks = forgetAsk(a.text);
    },
    /** Its answer came (the dock): back to its one line over the feed. */
    fold() {
      this.expanded = false;
    },
    /** After an ask: the list as kept (the dock keeps it). */
    reload() {
      this.asks = readAsks();
    },
  },
};
</script>

<template>
  <Box
    pad="4"
    data-testid="assistant-composer"
  >
    <Stack gap="4">
      <Box
        :bordered="!full"
        :radius="full ? 'none' : 'ctl'"
        :pad="full ? 0 : 3"
        data-testid="assistant-ask-line"
      >
        <Row
          gap="3"
          align="center"
        >
          <Box
            fill
            min-width="0"
          >
            <Stack gap="1">
              <UiHeading :level="3">
                Suggested work
              </UiHeading>
              <UiText
                v-if="!full"
                size="sm"
                tone="secondary"
                truncate
                data-testid="assistant-summary"
              >
                {{ text }}
              </UiText>
              <UiText
                v-else
                size="sm"
                tone="secondary"
              >
                The agent ranks your Workbench cards and says why. Nothing starts until you press.
              </UiText>
            </Stack>
          </Box>
          <template v-if="!full">
            <UiButton
              variant="link"
              size="small"
              flush
              aria-expanded="false"
              data-testid="assistant-change"
              @click="expanded = true"
            >
              Change
            </UiButton>
            <UiButton
              :variant="pressing ? 'secondary' : 'primary'"
              size="small"
              :busy="busy"
              :disabled="!text.trim()"
              data-testid="assistant-ask"
              @click="ask"
            >
              Ask
            </UiButton>
          </template>
          <UiButton
            v-else-if="quiet"
            variant="link"
            size="small"
            flush
            muted
            aria-expanded="true"
            data-testid="assistant-hide-options"
            @click="expanded = false"
          >
            Hide options
          </UiButton>
        </Row>
      </Box>

      <Stack
        v-if="full"
        gap="2"
      >
        <Row
          gap="2"
          wrap
          role="group"
          aria-label="I want to"
          data-testid="assistant-intents"
        >
          <Box :min-width="LABEL_WIDTH">
            <UiText
              size="sm"
              tone="muted"
            >
              I want to
            </UiText>
          </Box>
          <UiChip
            v-for="i in intents"
            :key="i.id"
            :selected="picked.intent === i.id"
            :solid="picked.intent === i.id"
            :aria-pressed="picked.intent === i.id ? 'true' : 'false'"
            :title="i.why"
            :data-testid="`assistant-intent-${ i.id }`"
            @click="pick('intent', i.id)"
          >
            {{ i.label }}
            <UiText
              v-if="i.count !== null"
              as="span"
              size="xs"
              :tone="picked.intent === i.id ? 'default' : 'muted'"
              tabular
            >
              {{ i.count }}
            </UiText>
          </UiChip>
        </Row>
        <Row
          v-if="scopes.length > 1"
          gap="2"
          wrap
          role="group"
          aria-label="From"
          data-testid="assistant-scopes"
        >
          <Box :min-width="LABEL_WIDTH">
            <UiText
              size="sm"
              tone="muted"
            >
              From
            </UiText>
          </Box>
          <UiChip
            v-for="s in scopes"
            :key="s.id"
            :selected="picked.scope === s.id"
            :solid="picked.scope === s.id"
            :aria-pressed="picked.scope === s.id ? 'true' : 'false'"
            :data-testid="`assistant-scope-${ s.id }`"
            @click="pick('scope', s.id)"
          >
            {{ s.label }}
            <UiText
              v-if="s.count !== null"
              as="span"
              size="xs"
              :tone="picked.scope === s.id ? 'default' : 'muted'"
              tabular
            >
              {{ s.count }}
            </UiText>
          </UiChip>
        </Row>
        <Row
          gap="2"
          wrap
          role="group"
          aria-label="I have"
          data-testid="assistant-times"
        >
          <Box :min-width="LABEL_WIDTH">
            <UiText
              size="sm"
              tone="muted"
            >
              I have
            </UiText>
          </Box>
          <UiChip
            v-for="t in TIMES"
            :key="t.id"
            :selected="picked.time === t.id"
            :solid="picked.time === t.id"
            :aria-pressed="picked.time === t.id ? 'true' : 'false'"
            :data-testid="`assistant-time-${ t.id }`"
            @click="pick('time', t.id)"
          >
            {{ t.label }}
          </UiChip>
        </Row>
        <!-- Quick by default: a casual ask should come back in seconds (the first real ask took 68 s at the default). -->
        <Row
          gap="2"
          wrap
          role="group"
          aria-label="Depth"
          data-testid="assistant-depths"
        >
          <Box :min-width="LABEL_WIDTH">
            <UiText
              size="sm"
              tone="muted"
            >
              Depth
            </UiText>
          </Box>
          <UiChip
            v-for="d in DEPTHS"
            :key="d.id"
            :selected="picked.depth === d.id"
            :solid="picked.depth === d.id"
            :aria-pressed="picked.depth === d.id ? 'true' : 'false'"
            :data-testid="`assistant-depth-${ d.id }`"
            @click="pick('depth', d.id)"
          >
            {{ d.label }}
          </UiChip>
        </Row>
      </Stack>

      <Stack
        v-if="full"
        gap="2"
      >
        <UiTextarea
          :model-value="text"
          :rows="3"
          aria-label="Your ask"
          data-testid="assistant-text"
          @update:model-value="typed"
        />
        <!-- Their own words: the choices above now change only which cards go with them. -->
        <Row
          v-if="edited"
          gap="2"
          wrap
          data-testid="assistant-own-words"
        >
          <UiText
            size="xs"
            tone="muted"
          >
            Your own words are kept; the choices above change only which cards go with them.
          </UiText>
          <UiButton
            variant="link"
            size="small"
            flush
            data-testid="assistant-reset"
            @click="reset"
          >
            Use the options' words
          </UiButton>
        </Row>
        <Row
          gap="2"
          wrap
        >
          <UiText
            size="xs"
            tone="muted"
          >
            {{ withWhat }} · Claude Code, {{ depthSay }}
          </UiText>
          <Spacer />
          <UiButton
            variant="primary"
            :busy="busy"
            :disabled="!text.trim()"
            data-testid="assistant-ask"
            @click="ask"
          >
            Ask
          </UiButton>
        </Row>
      </Stack>
      <Stack
        v-if="error || pending"
        gap="2"
      >
        <UiText
          v-if="error"
          size="sm"
          tone="error"
          role="alert"
        >
          {{ error }}
        </UiText>
        <!-- An ask on its way: said here, under its Ask, until the agent has answered; then that tab opens. -->
        <Row
          v-if="pending"
          gap="2"
          wrap
          data-testid="assistant-pending"
        >
          <UiSpinner size="sm" />
          <Box
            fill
            min-width="0"
          >
            <UiText
              size="sm"
              role="status"
            >
              Asking “{{ pending.text }}”{{ pending.cards ? ` · ranking ${ pending.cards } ${ pending.view ? `${ pending.view } ` : '' }cards` : '' }} · {{ pending.depth === 'thorough' ? 'Thorough, a minute or two' : 'Quick, usually under a minute' }} · {{ waited }} s
            </UiText>
          </Box>
          <UiButton
            variant="link"
            size="small"
            data-testid="assistant-pending-open"
            @click="$emit('open-pending')"
          >
            Open it now
          </UiButton>
        </Row>
      </Stack>

      <!-- The person's asks in this browser: starred first, then the newest; a press puts one back in the box. -->
      <Stack
        v-if="full && asks.length"
        gap="1"
        data-testid="assistant-asks"
      >
        <UiText
          size="xs"
          weight="semibold"
          tone="muted"
        >
          Your asks
        </UiText>
        <Row
          v-for="a in asks"
          :key="a.text"
          gap="1"
        >
          <Box
            fill
            min-width="0"
          >
            <UiMenuItem
              data-testid="assistant-ask-again"
              @click="reuse(a)"
            >
              <Box
                fill
                min-width="0"
              >
                <UiText
                  size="sm"
                  truncate
                >
                  {{ a.text }}
                </UiText>
              </Box>
              <UiText
                v-if="(a.uses || 0) > 1"
                size="xs"
                tone="muted"
                tabular
              >
                {{ a.uses }}×
              </UiText>
            </UiMenuItem>
          </Box>
          <UiIconButton
            icon="icon-star"
            size="sm"
            :active="!!a.starred"
            :aria-label="a.starred ? `Unstar “${ a.text }”` : `Star “${ a.text }”: kept at the top`"
            data-testid="assistant-ask-star"
            @click="star(a)"
          />
          <UiIconButton
            icon="icon-close"
            size="sm"
            :aria-label="`Forget “${ a.text }”`"
            data-testid="assistant-ask-forget"
            @click="forget(a)"
          />
        </Row>
      </Stack>
    </Stack>
  </Box>
</template>
