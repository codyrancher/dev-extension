<script setup lang="ts">
/**
 * "Waiting for a Confluence token · Connect": a conversation refused for want of a credential, said
 * where it happened (credentialWaits, chat-transcript.mjs). The same ask is an inbox item; this is
 * its copy in place, and Connect opens the same prompt: the secret's for a token, the inbox's for the
 * VPN and the shared browser's GitHub sign-in.
 */
import { ref } from 'vue';
import {
  Row, UiButton, UiIcon, UiText,
} from '../../ui';
import { promptForSecret } from '../../secret-prompt';
import { runInboxAction } from '../../inbox';

const props = defineProps<{ wait: { service: string; label: string; action: string } }>();

const busy = ref(false);
const done = ref(false);

async function connect(): Promise<void> {
  busy.value = true;
  try {
    done.value = props.wait.action
      ? await runInboxAction({ action: { id: props.wait.action } })
      : await promptForSecret(props.wait.service, `A conversation needs ${ props.wait.label }.`);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Row gap="2" align="center" data-testid="chat-credential-wait" :data-service="wait.service">
    <UiIcon name="icon-warning" size="sm" tone="asking" />
    <UiText size="xs">Waiting for {{ wait.label }}</UiText>
    <UiButton variant="secondary" size="small" :busy="busy" :done="done" done-label="Connected" @click="connect">Connect</UiButton>
  </Row>
</template>
