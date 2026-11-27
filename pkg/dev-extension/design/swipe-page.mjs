/**
 * Horizontal swipe helper for paginated containers on touch devices.
 *
 * Stacked-page physics:
 *   - Swipe left (next page): current page slides off to the left under your finger, revealing
 *     the next page underneath.
 *   - Swipe right (previous page): the previous page slides in on top from the left edge under
 *     your finger while the current page gently recedes underneath.
 *
 * Respects `prefers-reduced-motion: reduce`.
 */
export const SWIPE_THRESHOLD_PX = 48;
export const SWIPE_RATIO = 1.2;
const LOCK_PX = 10;
const EDGE_CAP_PX = 40;
const EXIT_MS = 150;
const ENTER_MS = 180;
const SPRING_MS = 200;
const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const EASE_IN = 'cubic-bezier(0.4, 0, 1, 1)';

export function swipeDirection(dx, dy, threshold = SWIPE_THRESHOLD_PX) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    return 0;
  }
  if (Math.abs(dx) < threshold || Math.abs(dx) < Math.abs(dy) * SWIPE_RATIO) {
    return 0;
  }

  return dx < 0 ? 1 : -1;
}

/** Whether a touch started inside an input or a genuinely horizontally scrollable element. */
export function isSwipeExcluded(target, root) {
  let el = target && target.nodeType === 1 ? target : target?.parentElement;

  while (el && el !== root) {
    const tag = el.tagName;

    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) {
      return true;
    }
    if (el.classList?.contains('ui-pager__markers') || el.classList?.contains('tabs')) {
      return true;
    }
    if (
      !el.classList?.contains('sortable-table-wrapper') &&
      !el.classList?.contains('sortable-table') &&
      el.scrollWidth > el.clientWidth + 16 &&
      typeof getComputedStyle === 'function'
    ) {
      const ox = getComputedStyle(el).overflowX;

      if (ox === 'auto' || ox === 'scroll') {
        return true;
      }
    }
    el = el.parentElement;
  }

  return false;
}

function reducedMotion() {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function clearVisual(node) {
  if (!node?.style) {
    return;
  }
  node.style.transition = '';
  node.style.transform = '';
  node.style.opacity = '';
  node.style.willChange = '';
}

export function attachPageSwipe(el, {
  onPrev, onNext, canPrev, canNext, target, onDrag, onDone, hasUnderlay = false,
} = {}) {
  if (!el) {
    return () => {};
  }

  let start = null;
  let axis = '';
  let lastDx = 0;
  let lastDir = 0;
  let phaseTimer = null;
  let settleTimer = null;
  let animating = false;

  const visual = () => (typeof target === 'function' ? target() : (target || el));

  const finishClear = (node, ms) => {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      clearVisual(node);
      onDone?.();
      animating = false;
    }, ms + 25);
  };

  const springBack = (node) => {
    if (!node?.style || reducedMotion()) {
      clearVisual(node);
      onDone?.();
      animating = false;

      return;
    }
    const width = Math.max(node.clientWidth || 320, 240);

    node.style.transition = `transform ${ SPRING_MS }ms ${ EASE_OUT }, opacity ${ SPRING_MS }ms ease`;
    node.style.transform = 'translate3d(0, 0, 0)';
    node.style.opacity = '1';
    if (lastDir < 0 && hasUnderlay) {
      // Slide the incoming previous-page overlay back off the left edge.
      onDrag?.(-1, 0, 0, width, true);
    } else {
      onDrag?.(0, 0, 0, width, true);
    }
    finishClear(node, SPRING_MS);
  };

  const commitSlide = (node, dir, onCommit) => {
    if (!node?.style || reducedMotion()) {
      onCommit();
      clearVisual(node);
      onDone?.();
      animating = false;

      return;
    }

    animating = true;
    clearTimeout(phaseTimer);
    clearTimeout(settleTimer);

    const width = Math.max(node.clientWidth || 320, 240);

    if (dir < 0 && hasUnderlay) {
      // Previous page: slide the previous-page overlay cleanly to 0 on top of the current page.
      onDrag?.(-1, 1, width, width, true);
      node.style.transition = `transform ${ EXIT_MS }ms ${ EASE_OUT }, opacity ${ EXIT_MS }ms ease`;
      node.style.transform = 'scale(0.97)';
      node.style.opacity = '0.55';

      phaseTimer = setTimeout(() => {
        onCommit();
        clearVisual(node);
        onDone?.();
        animating = false;
      }, EXIT_MS);

      return;
    }

    // Next page: slide current page off to the left revealing the next page underneath.
    const exitX = dir > 0 ? -width : width;

    onDrag?.(dir, 1, exitX, width, true);
    node.style.transition = `transform ${ EXIT_MS }ms ${ EASE_IN }, opacity ${ EXIT_MS }ms ease`;
    node.style.transform = `translate3d(${ exitX }px, 0, 0)`;
    node.style.opacity = hasUnderlay ? '0.9' : '0';

    phaseTimer = setTimeout(() => {
      onCommit();

      if (hasUnderlay) {
        clearVisual(node);
        onDone?.();
        animating = false;

        return;
      }

      const enterX = dir > 0 ? Math.round(width * 0.55) : -Math.round(width * 0.55);

      node.style.transition = 'none';
      node.style.transform = `translate3d(${ enterX }px, 0, 0)`;
      node.style.opacity = '0';
      void node.offsetWidth;
      node.style.transition = `transform ${ ENTER_MS }ms ${ EASE_OUT }, opacity ${ ENTER_MS }ms ease`;
      node.style.transform = 'translate3d(0, 0, 0)';
      node.style.opacity = '1';
      finishClear(node, ENTER_MS);
    }, EXIT_MS);
  };

  const onStart = (event) => {
    if (animating || !event.touches || event.touches.length !== 1) {
      start = null;

      return;
    }
    if (isSwipeExcluded(event.target, el)) {
      start = null;

      return;
    }
    if ((canPrev && !canPrev()) && (canNext && !canNext())) {
      start = null;

      return;
    }
    clearTimeout(phaseTimer);
    clearTimeout(settleTimer);
    start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    axis = '';
    lastDx = 0;
    lastDir = 0;
  };

  const onMove = (event) => {
    if (!start || !event.touches || event.touches.length !== 1) {
      return;
    }
    const dx = event.touches[0].clientX - start.x;
    const dy = event.touches[0].clientY - start.y;

    if (!axis) {
      if (Math.abs(dx) < LOCK_PX && Math.abs(dy) < LOCK_PX) {
        return;
      }
      axis = Math.abs(dx) >= Math.abs(dy) * 1.1 ? 'x' : 'y';
    }
    if (axis !== 'x') {
      return;
    }

    const node = visual();

    if (!node?.style || reducedMotion()) {
      return;
    }

    const dir = dx < 0 ? 1 : -1;
    const blocked = (dir > 0 && canNext && !canNext()) || (dir < 0 && canPrev && !canPrev());
    const width = Math.max(node.clientWidth || 320, 240);

    lastDx = dx;
    lastDir = blocked ? 0 : dir;
    node.style.willChange = 'transform';
    node.style.transition = 'none';

    if (blocked) {
      const offset = Math.sign(dx) * Math.min(EDGE_CAP_PX, Math.abs(dx) * 0.25);

      node.style.transform = `translate3d(${ offset.toFixed(1) }px, 0, 0)`;
      node.style.opacity = '1';
      onDrag?.(0, 0, 0, width, false);

      return;
    }

    const progress = Math.min(1, Math.abs(dx) / width);

    if (dir < 0 && hasUnderlay) {
      // Previous page slides IN ON TOP from the left; current page stays underneath and gently recedes.
      const scale = 1 - (0.03 * progress);
      const opacity = 1 - (0.45 * progress);

      node.style.transform = `scale(${ scale.toFixed(3) })`;
      node.style.opacity = opacity.toFixed(3);
      onDrag?.(-1, progress, Math.min(width, Math.max(0, dx)), width, false);
    } else {
      // Next page is revealed underneath while current page slides away to the left.
      node.style.transform = `translate3d(${ dx.toFixed(1) }px, 0, 0)`;
      node.style.opacity = '1';
      onDrag?.(1, Math.min(1, Math.abs(dx) / (width * 0.5)), dx, width, false);
    }
  };

  const onEnd = (event) => {
    const node = visual();

    if (!start || !event.changedTouches || event.changedTouches.length !== 1) {
      if (axis === 'x') {
        springBack(node);
      }
      start = null;
      axis = '';

      return;
    }
    const dx = event.changedTouches[0].clientX - start.x;
    const dy = event.changedTouches[0].clientY - start.y;
    const wasX = axis === 'x';

    start = null;
    axis = '';

    const dir = swipeDirection(dx, dy);

    if (dir > 0 && (!canNext || canNext())) {
      commitSlide(node, 1, () => onNext?.(event));
    } else if (dir < 0 && (!canPrev || canPrev())) {
      commitSlide(node, -1, () => onPrev?.(event));
    } else if (wasX || lastDx) {
      springBack(node);
    }
    lastDx = 0;
  };

  const onCancel = () => {
    if (axis === 'x' || lastDx) {
      springBack(visual());
    }
    start = null;
    axis = '';
    lastDx = 0;
  };

  el.addEventListener('touchstart', onStart, { passive: true });
  el.addEventListener('touchmove', onMove, { passive: true });
  el.addEventListener('touchend', onEnd, { passive: true });
  el.addEventListener('touchcancel', onCancel, { passive: true });

  return () => {
    clearTimeout(phaseTimer);
    clearTimeout(settleTimer);
    clearVisual(visual());
    onDone?.();
    el.removeEventListener('touchstart', onStart);
    el.removeEventListener('touchmove', onMove);
    el.removeEventListener('touchend', onEnd);
    el.removeEventListener('touchcancel', onCancel);
  };
}
