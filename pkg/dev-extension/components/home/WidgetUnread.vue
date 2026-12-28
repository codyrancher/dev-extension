<script>
// A My Work widget whose code could not be read (home/widgets.ts), said in the widget's place, where its skeleton stayed
// for good. A page opened before an update has to be loaded again; anything else is asked for again by itself, since
// loading the page without a connection loses all of it.
import { UiNoticeRow } from '../../ui';
import { PART_WORDS, partWords, reloadPart } from '../../page-parts';

export default {
  name: 'WidgetUnread',

  components: { UiNoticeRow },

  inject: ['readWidgetAgain'],

  props: {
    /** Why, which defineAsyncComponent hands its error component. */
    error: {
      type:    Object,
      default: null,
    },
  },

  data() {
    const { words, gone } = partWords(this.error) || { words: PART_WORDS.lost, gone: false };

    return { words, gone };
  },

  methods: {
    press() {
      return this.gone ? reloadPart() : this.readWidgetAgain();
    },
  },
};
</script>

<template>
  <UiNoticeRow
    as="div"
    tone="attention"
    icon="icon-warning"
    wrap
    :message="words"
    :action="gone ? 'Reload page' : 'Try again'"
    action-testid="widget-unread-action"
    data-testid="widget-unread"
    @action="press"
  />
</template>
