<script>
// Signing in to a Rancher Dev made (P2's design section 3), in its card: one split button whose face is Open Rancher
// and whose caret copies the admin password or the address. The password is never drawn, in full or in part; Copy puts
// it on the clipboard and the face says "Copied". The first time, one line says how to sign in. An instance made before
// passwords were its own says so in the attention tone, and its face is Set a new password, which acts only on the
// press and, failing, says so and leaves the old password working. `?rancher-preview=` draws each state and reads
// and writes nothing.
import { Stack, UiSplitButton, UiStatusLine } from '../../ui';
import { readInstanceSecret, copyInstancePassword, setNewInstancePassword } from '../../instance-password';
import { instancePasswordState, INSTANCE_PASSWORD_LINES, instancePasswordFailure } from '../../instance-password.mjs';

const PREVIEWS = ['first', 'own', 'shared', 'failed', 'setting'];

export default {
  name: 'RancherAccess',

  components: { Stack, UiSplitButton, UiStatusLine },

  props: {
    /** A Rancher instance (ranchers.ts, RancherTarget): its name, address and cluster. */
    rancher: { type: Object, required: true },
  },

  data() {
    return {
      state: 'unknown', busy: false, copied: '', failure: '', note: '', seen: true,
    };
  },

  computed: {
    preview() {
      const asked = String(this.$route?.query?.['rancher-preview'] || '');

      return PREVIEWS.includes(asked) ? asked : '';
    },

    face() {
      return this.state === 'shared' ? { id: 'set', label: 'Set a new password' } : { id: 'open', label: 'Open Rancher' };
    },

    menu() {
      const address = this.rancher.url ? [{ id: 'copy-address', label: 'Copy the address' }] : [];

      if (this.state === 'shared') {
        return [...(this.rancher.url ? [{ id: 'open', label: 'Open Rancher' }] : []), ...address];
      }

      return [...(this.state === 'own' ? [{ id: 'copy-password', label: 'Copy the admin password' }] : []), ...address];
    },

    firstLine() {
      return this.state === 'own' && !this.seen ? INSTANCE_PASSWORD_LINES.first : '';
    },

    sharedLine() {
      return INSTANCE_PASSWORD_LINES.shared;
    },
  },

  mounted() {
    if (this.preview) {
      this.state = this.preview === 'first' ? 'own' : (['failed', 'setting'].includes(this.preview) ? 'shared' : this.preview);
      this.seen = this.preview !== 'first';
      this.busy = this.preview === 'setting';
      this.failure = this.preview === 'failed' ? instancePasswordFailure(this.rancher.name, 'its Rancher pod could not be reached') : '';

      return;
    }
    this.seen = this.wasSeen();
    this.read();
  },

  methods: {
    async read() {
      this.state = instancePasswordState(await readInstanceSecret(this.rancher.clusterId || ''));
    },

    key() {
      return `dev.rancher-password-seen.${ this.rancher.name }`;
    },

    wasSeen() {
      try {
        return window.localStorage.getItem(this.key()) === '1';
      } catch {
        return true;
      }
    },

    markSeen() {
      this.seen = true;
      try {
        window.localStorage.setItem(this.key(), '1');
      } catch {}
    },

    flash(what) {
      this.copied = what;
      setTimeout(() => {
        this.copied = '';
      }, 1000);
    },

    async pick(id) {
      if (this.preview) {
        return;
      }
      this.note = '';
      if (id === 'open' && this.rancher.url) {
        this.markSeen();
        window.open(this.rancher.url, '_blank', 'noopener');
      } else if (id === 'copy-password') {
        try {
          await copyInstancePassword(this.rancher.clusterId || '');
          this.markSeen();
          this.flash('password');
        } catch (e) {
          this.note = String(e?.message || e);
        }
      } else if (id === 'copy-address' && this.rancher.url) {
        await navigator.clipboard.writeText(this.rancher.url).then(() => this.flash('address'), () => undefined);
      } else if (id === 'set') {
        this.busy = true;
        this.failure = '';
        const done = await setNewInstancePassword(this.rancher.name, this.rancher.clusterId || '');

        this.busy = false;
        if (done.ok) {
          this.seen = false;
          this.note = done.message;
          await this.read();
        } else {
          this.failure = done.message;
        }
      }
    },
  },
};
</script>

<template>
  <Stack
    gap="2"
    data-testid="dev-rancher-access"
    :data-state="state"
  >
    <UiStatusLine
      v-if="state === 'shared'"
      state="warn"
      data-testid="dev-rancher-password-shared"
    >
      {{ sharedLine }}
    </UiStatusLine>
    <UiStatusLine
      v-if="firstLine"
      state="info"
      data-testid="dev-rancher-password-first"
    >
      {{ firstLine }}
    </UiStatusLine>
    <UiStatusLine
      v-if="failure"
      state="error"
      data-testid="dev-rancher-password-failed"
    >
      {{ failure }}
    </UiStatusLine>
    <UiStatusLine
      v-if="note"
      state="info"
    >
      {{ note }}
    </UiStatusLine>
    <UiSplitButton
      variant="primary"
      :options="[face]"
      :value="face.id"
      :menu="menu"
      :label="`${ face.label }: ${ rancher.name }`"
      :more-label="`More for ${ rancher.name }`"
      :busy="busy"
      :done="!!copied"
      done-label="Copied"
      testid="dev-rancher-access"
      @pick="pick"
    >
      {{ face.label }}
    </UiSplitButton>
  </Stack>
</template>
