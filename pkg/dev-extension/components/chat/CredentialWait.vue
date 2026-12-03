<script setup lang="ts">
/**
 * "Waiting for a Confluence token · Connect": a conversation refused for want of a credential, said
 * where it happened (credentialWaits, chat-transcript.mjs). The same ask is an inbox item; this is
 * its copy in place, and Connect opens the same prompt: the secret's for a token, the inbox's for the
 * VPN and the shared browser's GitHub sign-in.
 *
 * Words in a transcript are only a reason to look: an agent reading code that mentions "Bad credentials"
 * drew the ask over a valid token (2026-12-03). Nothing is drawn or asked until Workbench's own reading
 * (credentialMissing, setup-status.ts) says the credential is missing or broken now.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue';
import {
  Row, UiButton, UiIcon, UiText,
} from '../../ui';
import { promptForSecret } from '../../secret-prompt';
import { runInboxAction } from '../../inbox';
import { ask, askState, askedByItself } from '../../connect';
import { credentialMissing } from '../../setup-status';

const props = defineProps<{ wait: { service: string; label: string; action: string }; latest?: boolean }>();
const emit = defineEmits<{ (e: 'connected', service: string): void }>();

const busy = ref(false);
const done = ref(false);
const missing = ref(false);
let gone = false;

onBeforeUnmount(() => {
  gone = true;
});

onMounted(async() => {
  missing.value = (await credentialMissing(props.wait.service)) === true;
  const key = `wait:${ props.wait.service }`;

  // A conversation left while the check was out asks nothing.
  if (missing.value && !gone && props.latest && !askedByItself.has(key) && !askState.open) {
    askedByItself.add(key);
    void connect();
  }
});

async function connect(): Promise<void> {
  busy.value = true;
  try {
    if (props.wait.service === 'github') {
      // A token that stopped working: the same ask as everywhere, in replace mode, and the conversation carries on.
      done.value = await ask('github', { mode: 'replace', reason: 'This token has expired or was revoked.' });
    } else {
      done.value = props.wait.action
        ? await runInboxAction({ action: { id: props.wait.action } })
        : await promptForSecret(props.wait.service, `A conversation needs ${ props.wait.label }.`);
    }
    if (done.value) {
      emit('connected', props.wait.service);
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <!-- GitHub refused the token an agent used: one question, onboarding P3's words; the conversation continues after the save. -->
  <Row v-if="missing && wait.service === 'github'" gap="2" align="center" wrap data-testid="chat-credential-wait" :data-service="wait.service">
    <UiText size="sm">GitHub is disconnected. Replace your token to continue.</UiText>
    <UiButton variant="secondary" size="small" :busy="busy" :done="done" done-label="Replaced" @click="connect">Replace token</UiButton>
  </Row>
  <Row v-else-if="missing" gap="2" align="center" data-testid="chat-credential-wait" :data-service="wait.service">
    <UiIcon name="icon-warning" size="sm" tone="asking" />
    <UiText size="xs">Waiting for {{ wait.label }}</UiText>
    <UiButton variant="secondary" size="small" :busy="busy" :done="done" done-label="Connected" @click="connect">Connect</UiButton>
  </Row>
</template>
