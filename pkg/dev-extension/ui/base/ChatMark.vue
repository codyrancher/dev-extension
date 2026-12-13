<script>
// The Conversations / Ask Dev mark: an outlined speech bubble with three dots, matching the
// stroke weight and sizing of Rancher's header icons (`icon-notify-bell`, etc.) since Rancher's
// icon font has no chat glyph.
export default { name: 'ChatMark' };
</script>

<template>
  <svg
    viewBox="0 0 20 20"
    width="1em"
    height="1em"
    fill="none"
    aria-hidden="true"
    focusable="false"
  >
    <path
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      d="M5 3.75h10a2.25 2.25 0 0 1 2.25 2.25v6A2.25 2.25 0 0 1 15 14.25H7.2l-3.95 3v-3A2.25 2.25 0 0 1 2.75 12V6A2.25 2.25 0 0 1 5 3.75Z"
    />
    <circle
      cx="6.75"
      cy="9"
      r="1"
      fill="currentColor"
    />
    <circle
      cx="10"
      cy="9"
      r="1"
      fill="currentColor"
    />
    <circle
      cx="13.25"
      cy="9"
      r="1"
      fill="currentColor"
    />
  </svg>
</template>
