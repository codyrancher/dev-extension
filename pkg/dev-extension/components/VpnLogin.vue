<script>
/**
 * Logging in to the shared VPN: the one-time code, and who is waiting for it.
 *
 * The username, password and the profile are in the person's secret store (Settings → VPN), so all
 * a daily login asks for is the code. The code field is always offered: dev-api reads the store again
 * for the login, so a status that said a key was missing cannot stand between the person and the VPN.
 *
 * Shown over every Dev page when something asked for the VPN while it was down (DevShell), and from the
 * Tools page's VPN card.
 */
import { LabeledInput } from '@components/Form/LabeledInput';
import {
  Box, Stack, UiBanner, UiButton, UiIcon, UiLink, UiModal, UiText,
} from '../ui';
import { vpnLogin, vpnDismiss } from '../vpn';
import { promptForSecret } from '../secret-prompt';
import { stamp } from '../automations';

export default {
  name: 'VpnLogin',

  components: {
    Box, LabeledInput, Stack, UiBanner, UiButton, UiIcon, UiLink, UiModal, UiText,
  },

  props: {
    /** dev-api's /vpn answer. */
    status: {
      type:    Object,
      default: () => ({}),
    },
  },

  emits: ['close', 'connected'],

  data() {
    return {
      /** Logged in: the button says so for a moment before the prompt closes. */
      connected: false,
      otp: '', busy: false, error: '',
    };
  },

  computed: {
    asks() {
      return this.status?.asks || [];
    },

    /** The keys the last read of the store did not hold; none when it held them or could not be read. */
    missing() {
      return this.status?.configured === false ? this.status.missing || [] : [];
    },
  },

  mounted() {
    this.$nextTick(() => this.$el?.querySelector?.('input')?.focus?.());
  },

  methods: {
    stamp,

    /** The VPN's keys, saved in place; the login form stays open behind the prompt. */
    async connectVpn() {
      await promptForSecret('vpn', 'A VPN login needs your SUSE username, password and the two files below the form.');
    },

    async submit() {
      const otp = this.otp.trim();

      if (!otp || this.busy) {
        return;
      }
      this.busy = true;
      this.error = '';
      try {
        const state = await vpnLogin(otp);

        if (state?.phase === 'connected') {
          // Said on the button that did it, for a moment, rather than as a Rancher growl (the notification rules).
          this.connected = true;
          this.$emit('connected', state);
          setTimeout(() => this.$emit('close'), 1500);

          return;
        }
        this.error = state?.note || `The VPN is ${ state?.phase || 'not up' }.`;
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.otp = '';
        this.busy = false;
      }
    },

    async notNow() {
      if (this.asks.length) {
        await vpnDismiss().catch(() => {});
      }
      this.$emit('close');
    },
  },
};
</script>

<template>
  <UiModal
    title="Log in to the ECM VPN"
    size="medium"
    data-testid="vpn-login"
    @close="notNow"
  >
    <Stack gap="4">
      <Stack
        v-if="asks.length"
        gap="1"
      >
        <UiText as="p">
          Waiting for it:
        </UiText>
        <UiText
          v-for="ask in asks"
          :key="ask.who"
          as="div"
        >
          <UiText weight="bold">{{ ask.who }}</UiText>
          <UiText tone="muted"> {{ stamp(ask.at) }}</UiText><template v-if="ask.reason"> - {{ ask.reason }}</template>
        </UiText>
      </Stack>
      <UiText
        as="p"
        tone="muted"
      >
        The lab's VPN ends every session after a day; one login reconnects every workspace.
        <template v-if="status.note && status.phase !== 'off'">
          Last: {{ status.note }}
        </template>
      </UiText>
      <!--
        What the last read of the store said, beside the form rather than instead of it: that read can be
        older than the store, and a login reads the store again and answers with what it really lacks.
      -->
      <UiBanner
        v-if="missing.length"
        color="warning"
        data-testid="vpn-login-missing"
      >
        <UiText>
          A login needs {{ missing.join(', ') }} in your secret store.
          <!-- onboarding: connected in place rather than in Settings (install-onboarding F20) -->
          <UiButton
            variant="link"
            size="small"
            data-testid="vpn-login-connect"
            @click="connectVpn"
          >
            Add them now
          </UiButton>
        </UiText>
      </UiBanner>
      <Box
        as="form"
        @submit.prevent="submit"
      >
        <LabeledInput
          v-model:value="otp"
          label="One-time code"
          placeholder="123456"
          :disabled="busy"
          data-testid="vpn-otp"
          autocomplete="one-time-code"
          inputmode="numeric"
        />
      </Box>
      <UiBanner
        v-if="error"
        color="error"
        :label="error"
      />
    </Stack>
    <template #footer>
      <UiButton
        variant="primary"
        :disabled="busy || connected || !otp.trim()"
        :busy="busy"
        :done="connected"
        done-label="Connected: workspaces can reach the lab"
        data-testid="vpn-login-submit"
        @click="submit"
      >
        {{ busy ? 'Connecting…' : 'Log in' }}
      </UiButton>
      <UiButton
        variant="secondary"
        :disabled="busy"
        data-testid="vpn-login-later"
        @click="notNow"
      >
        Not now
      </UiButton>
    </template>
  </UiModal>
</template>
