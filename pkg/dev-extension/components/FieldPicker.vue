<script>
import jsyaml from 'js-yaml';
import { LabeledInput } from '@components/Form/LabeledInput';
import {
  Box, Card, Row, Stack, UiBanner, UiField, UiIconButton, UiInput, UiText,
} from '../ui';
import {
  suggestedFields, searchFields, applyToggle, writeAt
} from '../fields';
import { dumpTemplate } from '../import-resource';

/**
 * Mark which fields of a resource somebody can change when they install the app.
 *
 * A Deployment is a hundred lines and three of them matter. Reading YAML to find those three,
 * then hand-typing `${image}` in the right place and remembering to put the old value in the
 * defaults, is the part of building an app that nobody enjoys and everybody gets wrong once.
 *
 * So: a short list of the fields that are usually the answer, each with its current value and a
 * switch. Flick it and the field becomes a parameter with its present value as the default;
 * flick it back and the value returns. A search box reaches everything else.
 *
 * The YAML remains the only copy. Every toggle rewrites it and re-reads it, so a field somebody
 * parameterised by hand shows here as already on, and nothing can drift out of step with what
 * will actually be deployed.
 */
export default {
  name: 'FieldPicker',

  components: {
    Box, Card, LabeledInput, Row, Stack, UiBanner, UiField, UiIconButton, UiInput, UiText,
  },

  props: {
    /** The template body. */
    content: {
      type:     String,
      required: true,
    },

    /** The app's values, so a default can be written beside the parameter that needs it. */
    values: {
      type:    Object,
      default: () => ({}),
    },

    /**
     * The words each parameter wears on the install form, keyed like `values`.
     *
     * Written here because this is the moment the words exist: the field's friendly label is on
     * screen when the toggle is flicked, and without recording it the install form is left
     * showing `image` where the definer was shown "Container Image".
     */
    labels: {
      type:    Object,
      default: () => ({}),
    },
  },

  emits: ['update:content', 'update:values', 'update:labels'],

  data() {
    return { query: '' };
  },

  computed: {
    manifest() {
      try {
        return jsyaml.load(this.content) || null;
      } catch {
        return null;
      }
    },

    suggested() {
      return this.manifest ? suggestedFields(this.manifest) : [];
    },

    found() {
      if (!this.manifest || !this.query.trim()) {
        return [];
      }

      const shown = new Set(this.suggested.map((field) => field.path));

      return searchFields(this.manifest, this.query).filter((field) => !shown.has(field.path));
    },
  },

  methods: {
    /**
     * Turn a field into a parameter, or turn it back into a value.
     *
     * On: the current value becomes the default and the field becomes `${name}`. Off: the
     * default is written back into the YAML and the value is dropped, because a default for a
     * parameter nothing refers to is exactly what the stale marker in the values editor
     * complains about.
     */
    toggle(field) {
      const manifest = this.manifest;

      if (!manifest) {
        return;
      }

      const { values, labels } = applyToggle(manifest, field.path, this.values, this.labels);

      this.$emit('update:content', dumpTemplate(manifest));
      this.$emit('update:values', values);
      this.$emit('update:labels', labels);
    },

    /**
     * Rename a parameter.
     *
     * Both halves move together: the placeholder in the YAML and the key in the values. Doing
     * one without the other is a template referring to a value that does not exist, which
     * renders as the literal `${old}` on a cluster.
     */
    rename(field, name) {
      const next = (name || '').trim();

      if (!next || next === field.parameter || !this.manifest) {
        return;
      }

      const manifest = this.manifest;
      const values = { ...this.values };
      const labels = { ...this.labels };

      values[next] = values[field.parameter];
      delete values[field.parameter];

      if (labels[field.parameter] !== undefined) {
        labels[next] = labels[field.parameter];
        delete labels[field.parameter];
      }

      writeAt(manifest, field.path, `\${${ next }}`);

      this.$emit('update:content', dumpTemplate(manifest));
      this.$emit('update:values', values);
      this.$emit('update:labels', labels);
    },

    setDefault(field, value) {
      this.$emit('update:values', { ...this.values, [field.parameter]: value });
    },

    defaultFor(field) {
      return field.parameter ? (this.values[field.parameter] ?? '') : '';
    },
  },
};
</script>

<template>
  <Box pad="3">
    <Stack gap="3">
      <UiBanner
        v-if="!manifest"
        color="warning"
        :label="t('appsPlus.fields.unparsed')"
      />

      <template v-else>
        <UiText
          as="p"
          size="xs"
          tone="muted"
        >
          {{ t('appsPlus.fields.hint') }}
        </UiText>

        <Card
          v-for="field in suggested"
          :key="field.path"
          row
          pad="2"
          gap="2"
          :tone="field.parameter ? 'raised' : 'plain'"
        >
          <UiIconButton
            :icon="field.parameter ? 'icon-checkmark' : 'icon-plus'"
            :tone="field.parameter ? 'accent' : 'muted'"
            size="sm"
            :aria-pressed="!!field.parameter"
            :aria-label="field.label"
            @click="toggle(field)"
          />

          <Stack
            gap="1"
            fill
          >
            <UiText
              v-if="field.friendly"
              size="sm"
              weight="semibold"
            >
              {{ field.friendly }}
            </UiText>
            <UiText
              size="xs"
              mono
              tone="muted"
            >
              {{ field.label }}
            </UiText>

            <Row
              v-if="field.parameter"
              gap="2"
              wrap
            >
              <UiField :label="t('appsPlus.fields.name')">
                <UiInput
                  :model-value="field.parameter"
                  @change="e => rename(field, e.target.value)"
                />
              </UiField>
              <UiField :label="t('appsPlus.fields.default')">
                <UiInput
                  :model-value="defaultFor(field)"
                  @change="e => setDefault(field, e.target.value)"
                />
              </UiField>
            </Row>
            <UiText
              v-else
              size="xs"
              tone="muted"
              truncate
            >
              {{ field.value }}
            </UiText>
          </Stack>
        </Card>

        <LabeledInput
          v-model:value="query"
          :label="t('appsPlus.fields.search')"
          :placeholder="t('appsPlus.fields.searchPlaceholder')"
        />

        <Card
          v-for="field in found"
          :key="field.path"
          row
          pad="2"
          gap="2"
        >
          <UiIconButton
            icon="icon-plus"
            size="sm"
            :aria-label="field.label"
            @click="toggle(field)"
          />
          <Stack
            gap="1"
            fill
          >
            <UiText
              v-if="field.friendly"
              size="sm"
              weight="semibold"
            >
              {{ field.friendly }}
            </UiText>
            <UiText
              size="xs"
              mono
              tone="muted"
            >
              {{ field.label }}
            </UiText>
            <UiText
              size="xs"
              tone="muted"
              truncate
            >
              {{ field.value }}
            </UiText>
          </Stack>
        </Card>
      </template>
    </Stack>
  </Box>
</template>
