<script>
// Settings → Agent CLI: how new conversations connect, the Claude login or Claude Platform on AWS (spec v2,
// 2026-12-15). One choice for the cluster that moves only new conversations; each keeps the one it started on, and
// the note says how many are on each.
//
// AWS asks for its key, workspace and region, and Check and save asks AWS with the free GET /v1/models before dev-api
// keeps anything: a field AWS did not take says why, and nothing is saved. The key, once saved, is only "Key saved"
// with Replace: dev-api never sends it back.
import { readClaudeConnection, saveClaudeConnection } from '../../claude-connect';
import {
  CLAUDE_CONNECTION_REGION, claudeConnectionProblems, claudeConnectionLine, claudeConnectionStateText, claudeConnectionCountsNote,
} from '../../claude-connection.mjs';
import {
  Row, Stack, UiButton, UiField, UiInput, UiRadioGroup, UiResultLine, UiSecretInput, UiText,
} from '../../ui';

export default {
  name: 'ClaudeConnection',

  components: {
    Row, Stack, UiButton, UiField, UiInput, UiRadioGroup, UiResultLine, UiSecretInput, UiText,
  },

  data() {
    return {
      /** dev-api's GET /claude/connection, or null before it answered. */
      view:      null,
      readError: '',
      /** The option shown, which is the saved choice until somebody picks the other. */
      pick:      'login',
      key:       '',
      workspace: '',
      region:    CLAUDE_CONNECTION_REGION,
      replacing: false,
      busy:      false,
      /** AWS's answer to the last Check and save that it did not take: `{ field, message }`. */
      refused:   null,
      saved:     '',
      failed:    '',
    };
  },

  computed: {
    CHOICES: () => [{ value: 'login', label: 'Claude login' }, { value: 'aws', label: 'Claude Platform on AWS' }],

    /** The saved AWS values and their check, as one line; '' with none saved. */
    savedLine() {
      const v = this.view;

      if (!v?.workspace) {
        return '';
      }

      return [claudeConnectionLine(v), v.keySaved ? claudeConnectionStateText(v.state) : '', v.keySaved ? 'Key saved' : 'No key saved'].filter(Boolean).join(' · ');
    },

    /** The key is typed only when none is saved or it is being replaced. */
    keyTyped() {
      return !this.view?.keySaved || this.replacing;
    },

    /** What is wrong with each field as typed; an empty field only keeps the button disabled. */
    problems() {
      return claudeConnectionProblems({ key: this.keyTyped ? this.key : '', workspace: this.workspace, region: this.region }, { keySaved: !this.keyTyped });
    },

    canSave() {
      if (!this.view || this.busy) {
        return false;
      }
      if (this.pick === 'login') {
        return this.view.via !== 'login';
      }

      return !this.problems.key && !this.problems.workspace && !this.problems.region;
    },

    countsNote() {
      return claudeConnectionCountsNote(this.view?.counts);
    },
  },

  mounted() {
    this.read();
  },

  methods: {
    async read() {
      try {
        this.show(await readClaudeConnection());
        this.readError = '';
      } catch (e) {
        this.readError = `The in-cluster API could not say how conversations connect: ${ e.message || e }`;
      }
    },

    /** Take dev-api's view, and fill the fields from what is saved. */
    show(view) {
      this.view = view;
      this.pick = view.via === 'aws' ? 'aws' : 'login';
      this.workspace = view.workspace || '';
      this.region = view.region || CLAUDE_CONNECTION_REGION;
      this.key = '';
      this.replacing = false;
    },

    /** A field's sentence: AWS's, for the field it named, else what is wrong with what is typed (not with an empty one). */
    fieldError(field) {
      if (this.refused?.field === field) {
        return this.refused.message;
      }
      const typed = { key: this.key, workspace: this.workspace, region: this.region }[field];

      return typed ? this.problems[field] : '';
    },

    edit(field, value) {
      this[field] = value;
      this.refused = null;
      this.saved = '';
      this.failed = '';
    },

    pickVia(via) {
      this.pick = via;
      this.refused = null;
      this.saved = '';
      this.failed = '';
    },

    async save() {
      this.busy = true;
      this.refused = null;
      this.saved = '';
      this.failed = '';
      try {
        const body = this.pick === 'aws' ? {
          via: 'aws', key: this.keyTyped ? this.key : '', workspace: this.workspace.trim(), region: this.region.trim(),
        } : { via: 'login' };
        const answer = await saveClaudeConnection(body);

        if (!answer?.ok) {
          if (answer?.field) {
            this.refused = { field: answer.field, message: answer.message };
          } else {
            this.failed = answer?.message || 'It was not saved.';
          }

          return;
        }
        this.show(answer);
        this.saved = this.pick === 'aws' ? 'Saved. New conversations start on Claude Platform on AWS.' : 'Saved. New conversations start on the Claude login.';
      } catch (e) {
        this.failed = e.message || String(e);
      } finally {
        this.busy = false;
      }
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="claude-connection"
  >
    <UiText weight="semibold">
      How new conversations connect
    </UiText>
    <UiText
      v-if="readError"
      size="sm"
      tone="error"
      role="alert"
    >
      {{ readError }}
    </UiText>
    <UiRadioGroup
      :model-value="pick"
      :options="CHOICES"
      data-testid="claude-connection-choice"
      @update:model-value="pickVia"
    />
    <UiText
      v-if="savedLine"
      size="sm"
      tone="muted"
      data-testid="claude-connection-saved"
    >
      {{ savedLine }}
    </UiText>
    <Stack
      v-if="pick === 'aws'"
      gap="2"
    >
      <UiField
        label="API key"
        :error="fieldError('key')"
      >
        <Row
          v-if="!keyTyped"
          gap="2"
          align="center"
        >
          <UiText data-testid="claude-connection-key-saved">
            Key saved
          </UiText>
          <UiButton
            size="small"
            :disabled="busy"
            data-testid="claude-connection-key-replace"
            @click="replacing = true"
          >
            Replace
          </UiButton>
        </Row>
        <UiSecretInput
          v-else
          connection="claude-platform"
          aria-label="API key"
          :model-value="key"
          :readonly="busy"
          data-testid="claude-connection-key"
          @update:model-value="edit('key', $event)"
          @enter="canSave && save()"
        />
      </UiField>
      <UiField
        label="Workspace ID"
        :error="fieldError('workspace')"
      >
        <UiInput
          aria-label="Workspace ID"
          placeholder="wrkspc_…"
          autocomplete="off"
          :model-value="workspace"
          :disabled="busy"
          data-testid="claude-connection-workspace"
          @update:model-value="edit('workspace', $event)"
        />
      </UiField>
      <UiField
        label="Region"
        :error="fieldError('region')"
      >
        <UiInput
          aria-label="Region"
          autocomplete="off"
          :model-value="region"
          :disabled="busy"
          data-testid="claude-connection-region"
          @update:model-value="edit('region', $event)"
        />
      </UiField>
    </Stack>
    <Row>
      <UiButton
        variant="primary"
        :disabled="!canSave"
        :busy="busy"
        data-testid="claude-connection-save"
        @click="save"
      >
        {{ pick === 'aws' ? 'Check and save' : 'Save' }}
      </UiButton>
    </Row>
    <UiResultLine
      v-if="saved || failed"
      :tone="failed ? 'error' : 'done'"
      data-testid="claude-connection-result"
    >
      {{ failed || saved }}
    </UiResultLine>
    <UiText
      size="sm"
      tone="muted"
      data-testid="claude-connection-counts"
    >
      {{ countsNote }}
    </UiText>
  </Stack>
</template>
