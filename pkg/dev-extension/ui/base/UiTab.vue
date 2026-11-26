<script>
// Individual tab panel wrapping Rancher's Tab component.
import Tab from '@shell/components/Tabbed/Tab';

export default {
  name: 'UiTab',

  components: { Tab },

  props: {
    name: {
      type:     String,
      required: true,
    },

    label: {
      type:     String,
      required: true,
    },

    weight: {
      type:    Number,
      default: 0,
    },
  },
};
</script>

<template>
  <Tab
    :name="name"
    :label="label"
    :weight="weight"
  >
    <slot />
  </Tab>
</template>
