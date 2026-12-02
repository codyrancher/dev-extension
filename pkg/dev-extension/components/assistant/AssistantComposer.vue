<script>
/**
 * The Assistant's ask (assistant-prompts.mjs, spec step 1): options - what the person wants to do, which of their
 * work, how long they have - that write an editable sentence, Ask, and the person's asks to reuse (starred first).
 * It only asks: the dock (AgentPanel) makes the conversation, with the Workbench's snapshot beside it.
 *
 * The person, 2026-12-02: "we click on suggested work, we receive like a modal that is mostly the prompt. Would be
 * easier if the prompt is suggested or has options."
 */
import {
  Box, Row, Spacer, Stack, UiButton, UiChip, UiIconButton, UiMenuItem, UiText, UiTextarea,
} from '../../ui';
import {
  ASSISTANT_INTENTS, ASSISTANT_SCOPES, ASSISTANT_TIMES, ASSISTANT_DEPTHS, ASSISTANT_DEFAULTS, composeAsk,
} from '../../assistant-prompts.mjs';
import { readAsks, starAsk, forgetAsk } from '../../assistant';

export default {
  name: 'AssistantComposer',

  components: {
    Box, Row, Spacer, Stack, UiButton, UiChip, UiIconButton, UiMenuItem, UiText, UiTextarea,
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
    /** The intent it was opened for, '' to keep the person's last. */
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
    error: {
      type:    String,
      default: '',
    },
  },

  emits: ['ask'],

  data() {
    return {
      picked: { ...ASSISTANT_DEFAULTS, intent: this.intent || ASSISTANT_DEFAULTS.intent },
      text:   '',
      edited: false,
      asks:   readAsks(),
    };
  },

  computed: {
    INTENTS: () => ASSISTANT_INTENTS,
    TIMES:   () => ASSISTANT_TIMES,
    DEPTHS:  () => ASSISTANT_DEPTHS,
    /** What the ask runs on, said under the box. */
    depthSay() {
      return (ASSISTANT_DEPTHS.find((d) => d.id === this.picked.depth) || ASSISTANT_DEPTHS[0]).say;
    },
    /** "This view · Fleet" when a view narrows the Workbench; "All my work" always. */
    scopes() {
      return ASSISTANT_SCOPES.map((s) => ({ ...s, label: s.id === 'view' && this.view ? `This view · ${ this.view }` : s.label }))
        .filter((s) => s.id !== 'view' || this.withWorkbench);
    },
    composed() {
      return composeAsk({ ...this.picked, scope: this.withWorkbench ? this.picked.scope : 'all', viewName: this.view });
    },
  },

  watch: {
    /** The options write the sentence until the person writes their own. */
    composed: {
      handler(now) {
        if (!this.edited) {
          this.text = now;
        }
      },
      immediate: true,
    },
    opened() {
      if (this.intent) {
        this.picked = { ...this.picked, intent: this.intent };
      }
      this.asks = readAsks();
    },
  },

  methods: {
    pick(key, id) {
      this.picked = { ...this.picked, [key]: id };
      // A choice after writing your own: the options' words again, as the choice asks.
      this.edited = false;
      this.text = this.composed;
    },
    /** How much thinking: the sentence stays as it is. */
    pickDepth(id) {
      this.picked = { ...this.picked, depth: id };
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
        text, intent: this.picked.intent, scope: this.withWorkbench ? this.picked.scope : 'all', time: this.picked.time, depth: this.picked.depth,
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
      <Stack gap="1">
        <UiText
          size="md"
          weight="semibold"
        >
          What should you work on?
        </UiText>
        <UiText
          size="sm"
          tone="secondary"
        >
          Pick what you want and how long you have. The agent ranks the work Workbench already lists for you, says why,
          and names the button to press. It suggests; you press.
        </UiText>
      </Stack>

      <Stack gap="2">
        <Row
          gap="2"
          wrap
          data-testid="assistant-intents"
        >
          <UiText
            size="sm"
            tone="muted"
          >
            I want to
          </UiText>
          <UiChip
            v-for="i in INTENTS"
            :key="i.id"
            :selected="picked.intent === i.id"
            :aria-pressed="picked.intent === i.id ? 'true' : 'false'"
            :data-testid="`assistant-intent-${ i.id }`"
            @click="pick('intent', i.id)"
          >
            {{ i.label }}
          </UiChip>
        </Row>
        <Row
          v-if="scopes.length > 1"
          gap="2"
          wrap
          data-testid="assistant-scopes"
        >
          <UiText
            size="sm"
            tone="muted"
          >
            From
          </UiText>
          <UiChip
            v-for="s in scopes"
            :key="s.id"
            :selected="picked.scope === s.id"
            :aria-pressed="picked.scope === s.id ? 'true' : 'false'"
            :data-testid="`assistant-scope-${ s.id }`"
            @click="pick('scope', s.id)"
          >
            {{ s.label }}
          </UiChip>
        </Row>
        <Row
          gap="2"
          wrap
          data-testid="assistant-times"
        >
          <UiText
            size="sm"
            tone="muted"
          >
            I have
          </UiText>
          <UiChip
            v-for="t in TIMES"
            :key="t.id"
            :selected="picked.time === t.id"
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
          data-testid="assistant-depths"
        >
          <UiText
            size="sm"
            tone="muted"
          >
            Answer
          </UiText>
          <UiChip
            v-for="d in DEPTHS"
            :key="d.id"
            :selected="picked.depth === d.id"
            :aria-pressed="picked.depth === d.id ? 'true' : 'false'"
            :data-testid="`assistant-depth-${ d.id }`"
            @click="pickDepth(d.id)"
          >
            {{ d.label }}
          </UiChip>
        </Row>
      </Stack>

      <Stack gap="2">
        <UiTextarea
          :model-value="text"
          :rows="3"
          aria-label="Your ask"
          data-testid="assistant-text"
          @update:model-value="typed"
        />
        <Row
          gap="2"
          wrap
        >
          <UiText
            size="xs"
            tone="muted"
          >
            {{ withWorkbench ? 'With the cards on your Workbench' : 'Reads your work from GitHub' }} · Claude Code, {{ depthSay }} · runs when you press Ask
          </UiText>
          <Spacer />
          <UiButton
            v-if="edited"
            variant="link"
            size="small"
            data-testid="assistant-reset"
            @click="reset"
          >
            Use the options' words
          </UiButton>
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
        <UiText
          v-if="error"
          size="sm"
          tone="error"
          role="alert"
        >
          {{ error }}
        </UiText>
      </Stack>

      <!-- The person's asks in this browser: starred first, then the newest; a press puts one back in the box. -->
      <Stack
        v-if="asks.length"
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
