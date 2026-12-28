<script>
/** An automation's name, which opens its runs, and whether it is an agent or a script. */
import { UiBadge, UiLink, UiText } from '../../ui';

export default {
  name: 'AutomationName',

  components: { UiBadge, UiLink, UiText },

  props: {
    row: {
      type:     Object,
      required: true,
    },
  },

  emits: ['open'],
};
</script>

<template>
  <UiLink
    href="#"
    :data-testid="`agent-card-${ row.name }`"
    @click.prevent="$emit('open')"
  >
    <UiText
      mono
      weight="semibold"
    >
      {{ row.name }}
    </UiText>
  </UiLink>
  <UiBadge
    :tone="row.kind === 'Script' ? 'muted' : 'accent'"
    size="xs"
  >
    {{ row.kind }}
  </UiBadge>
</template>
