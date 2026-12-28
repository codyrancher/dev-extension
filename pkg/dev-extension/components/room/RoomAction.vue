<script>
// The one button of a thing that waits in line: Start now or Take it out, with the rest in its caret, as
// room-words.mjs roomEntryAction says for the level the Rancher is at now. Nothing is drawn for somebody who may only look.
import { UiDialog } from '../../ui';
import ask from '../ask';
import SetupAction from '../setup/SetupAction.vue';
import { lineNow, roomAct } from '../../room';
import { roomEntryAction, roomNamed } from '../../room-words.mjs';

export default {
  name: 'RoomAction',

  components: { SetupAction, UiDialog },

  mixins: [ask],

  props: {
    /** The waiting thing, as dev-api answered it (designs/capacity/api.md, section 1). */
    line: { type: Object, required: true },
    variant: { type: String, default: 'secondary' },
  },

  /** `done` once the line changed, for a page that has to read again; `failed` with why it did not. */
  emits: ['done', 'failed'],

  data() {
    return { busy: false };
  },

  computed: {
    now() {
      return lineNow(this.line);
    },

    action() {
      return roomEntryAction(this.now);
    },
  },

  methods: {
    async pick(id) {
      if (this.busy) {
        return;
      }
      this.busy = id !== 'start-anyway';
      try {
        const done = await roomAct(id, this.now, (question) => this.askText(question).then((text) => {
          this.busy = text !== null;

          return text;
        }));

        if (done) {
          this.$emit('done', id);
        }
      } catch (e) {
        this.$emit('failed', `${ roomNamed(this.now) }: ${ e?.message || e }`);
      } finally {
        this.busy = false;
      }
    },
  },
};
</script>

<template>
  <SetupAction
    v-if="action"
    bare
    :face="action.face"
    :menu="action.menu"
    :about="now.what"
    :variant="variant"
    :busy="busy"
    testid="dev-room-action"
    @pick="pick"
  />
  <UiDialog
    v-if="asking"
    v-bind="asking.question"
    @confirm="asking.answer(true, $event)"
    @cancel="asking.answer(false)"
  />
</template>
