/**
 * TmuxLegacyAdapter: thin ProviderAdapter wrapper representing the default `'tmux'` mode.
 *
 * Allows `state-api.mjs` and `ProviderAdapterManager` to route uniformly across `tmux`, `acp`,
 * and `stream-json` conversations while keeping all existing tmux pane behavior (`pane-send.mjs`,
 * `chat-read.mjs`, `paneKeys`, `sessions.sh`) untouched.
 *
 * Node builtins only: runs directly from the agent pod's /seed ConfigMap mount.
 */

import crypto from 'node:crypto';

import {
  ADAPTER_EVENT_TYPES,
  ProviderAdapter,
} from './provider-adapter.mjs';

export class TmuxLegacyAdapter extends ProviderAdapter {
  /**
   * @param {object} opts
   * @param {string} opts.id Conversation identifier
   * @param {(opts: object) => Promise<object>} [opts.onStart] Hook to ensure the tmux pane exists
   * @param {(text: string, attachments: Array<object>) => Promise<object>} [opts.onSend] Hook delegating to `paneType` / `pane-send.mjs`
   * @param {(keys: Array<string>, literal?: boolean) => Promise<object>} [opts.onKeys] Hook delegating to `paneKeys`
   * @param {() => Promise<object>} [opts.onInterrupt] Hook to send Escape/Ctrl-C to the tmux pane
   * @param {() => Promise<void>} [opts.onPause] Hook called when pausing the legacy wrapper
   * @param {() => Promise<void>} [opts.onClose] Hook called when closing the legacy wrapper
   */
  constructor(opts = {}) {
    super({ ...opts, adapter: 'tmux' });
    this._hooks = {
      onStart:     typeof opts.onStart === 'function' ? opts.onStart : null,
      onSend:      typeof opts.onSend === 'function' ? opts.onSend : null,
      onKeys:      typeof opts.onKeys === 'function' ? opts.onKeys : null,
      onInterrupt: typeof opts.onInterrupt === 'function' ? opts.onInterrupt : null,
      onPause:     typeof opts.onPause === 'function' ? opts.onPause : null,
      onClose:     typeof opts.onClose === 'function' ? opts.onClose : null,
    };
  }

  async startSession(opts = {}) {
    if (this._hooks.onStart) {
      await this._hooks.onStart(opts);
    }
    this.started = true;
    this.paused = false;
    this.closed = false;
    this.updateState({ phase: 'idle', error: '' });

    return {
      sessionId: this.state.sessionId || this.id,
      state:     this.snapshot(),
    };
  }

  async sendTurn(text, attachments = []) {
    if (this.closed) {
      throw new Error('Tmux legacy adapter is closed');
    }
    const content = String(text || '');

    if (!content.trim() && (!Array.isArray(attachments) || attachments.length === 0)) {
      throw new Error('Cannot send an empty turn');
    }
    const turnId = `tmux-${ crypto.randomBytes(6).toString('hex') }`;

    this.emitEvent(ADAPTER_EVENT_TYPES.TURN_START, { turnId, text: content });

    let result = { said: 'SENT' };

    if (this._hooks.onSend) {
      result = await this._hooks.onSend(content, attachments);
    }

    return {
      queued: false,
      turnId,
      result,
      state:  this.snapshot(),
    };
  }

  async interruptTurn() {
    if (this.closed) {
      return { interrupted: false };
    }
    if (this._hooks.onInterrupt) {
      await this._hooks.onInterrupt();
    } else if (this._hooks.onKeys) {
      await this._hooks.onKeys(['Escape'], false);
    }

    return { interrupted: true };
  }

  async respondToRequest(requestId, decision) {
    if (this.closed) {
      throw new Error('Tmux legacy adapter is closed');
    }
    if (this._hooks.onKeys && decision?.keys) {
      await this._hooks.onKeys(decision.keys, Boolean(decision.literal));
    }
    this.emitEvent(ADAPTER_EVENT_TYPES.REQUEST_RESOLVED, {
      requestId: String(requestId || ''),
      decision,
    });

    return { requestId: String(requestId || ''), decision };
  }

  async respondToUserInput(requestId, answers) {
    if (this.closed) {
      throw new Error('Tmux legacy adapter is closed');
    }
    if (this._hooks.onKeys && typeof answers === 'string') {
      await this._hooks.onKeys([answers], true);
      await this._hooks.onKeys(['Enter'], false);
    }
    this.emitEvent(ADAPTER_EVENT_TYPES.REQUEST_RESOLVED, {
      requestId: String(requestId || ''),
      answers,
    });

    return { requestId: String(requestId || ''), answers };
  }

  async pause() {
    if (this._hooks.onPause) {
      await this._hooks.onPause();
    }
    this.paused = true;

    return { paused: true };
  }

  async close() {
    if (this._hooks.onClose) {
      await this._hooks.onClose();
    }
    await super.close();

    return { closed: true };
  }
}
