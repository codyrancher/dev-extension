// A chat block that failed stays failed while its message goes on (components/chat/ChatHookBlock.vue): it is tried again
// when the block or its hook changes, not at every word written after it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ref, reactive, watch, nextTick } from 'vue';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(PKG, 'components/chat/ChatHookBlock.vue'), 'utf8');
const [clears] = /^watch\([\s\S]*?\n\}?,?\s*\);\n/m.exec(source);

test('a failed block is not mounted again by the words after it, and is by a new block or a saved hook', async() => {
  const props = reactive({ segment: { key: 'turn:0' } });
  const entry = ref({ renderKey: 1 });
  const blockError = ref('');
  const after = async(change) => {
    blockError.value = 'It broke.';
    change();
    await nextTick();

    return blockError.value;
  };

  new Function('watch', 'props', 'entry', 'blockError', clears)(watch, props, entry, blockError);
  assert.equal(await after(() => {
    props.segment = { key: 'turn:0' };
  }), 'It broke.', 'the same block, worked out again as the message grew');
  assert.equal(await after(() => {
    entry.value = { renderKey: 2 };
  }), '');
  assert.equal(await after(() => {
    props.segment = { key: 'turn:1' };
  }), '');
});
