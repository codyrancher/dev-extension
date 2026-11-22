<script>
// The Conversations mark: a solid speech bubble with three cutout dots, matching the weight and
// sizing of ToolMark and StrataMark (`currentColor`, 1em) since Rancher's icon font has no chat
// glyph.
export default { name: 'ChatMark' };
</script>

<template>
  <svg
    viewBox="0 0 20 20"
    width="1em"
    height="1em"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
  >
    <path
      fill-rule="evenodd"
      d="M5 3h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H7.4l-4.2 3.2a.6.6 0 0 1-.95-.48V14.7A3 3 0 0 1 2 12V6a3 3 0 0 1 3-3Zm1.5 4.85a1.15 1.15 0 1 0 0 2.3 1.15 1.15 0 0 0 0-2.3Zm3.5 0a1.15 1.15 0 1 0 0 2.3 1.15 1.15 0 0 0 0-2.3Zm3.5 0a1.15 1.15 0 1 0 0 2.3 1.15 1.15 0 0 0 0-2.3Z"
    />
  </svg>
</template>
