// UiProgressBar's label column, sized for "CPU": a longer label asks for the width it needs, as a longer value does.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Vue, compile, mount } from './sfc-mount-rig.mjs';

test('a longer label takes the width it is given, so it is not drawn over the bar', () => {
  const UiProgressBar = compile('ui/base/UiProgressBar.vue', {});
  const width = (props) => {
    const page = mount(() => Vue.h(UiProgressBar, { value: 42, valueText: '42%', ...props }));
    const at = page.host.querySelector('.ui-progress-row__label').style.width;

    page.unmount();

    return at;
  };

  assert.equal(width({ label: 'Processor', labelWidth: '72px' }), '72px');
  assert.equal(width({ label: 'CPU' }), '', 'the stylesheet\'s own');
});
