// Injected into the page being captured. The service worker drives it through
// window.__fullPageSnap: prepare() -> moveTo(y) for each frame -> restore().
(() => {
  if (window.__fullPageSnap) return;

  const STYLE_ID = '__full-page-snap-style';
  const SCROLLER_ATTR = 'data-full-page-snap-scroller';
  let state = null;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const nextPaint = () =>
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

  // Most pages scroll the document. Web apps often keep the document fixed and
  // scroll one big inner element instead; find it so we can scroll that.
  function findInnerScroller() {
    const root = document.scrollingElement || document.documentElement;
    if (root.scrollHeight - window.innerHeight > 1) return null;

    let best = null;
    let bestArea = 0;
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollHeight - el.clientHeight <= 1) continue;
      const overflowY = getComputedStyle(el).overflowY;
      if (overflowY !== 'auto' && overflowY !== 'scroll') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < window.innerWidth * 0.5 || rect.height < window.innerHeight * 0.5) continue;
      const area = rect.width * rect.height;
      if (area > bestArea) {
        best = el;
        bestArea = area;
      }
    }
    return best;
  }

  // Sticky elements would be repeated in every frame, and fixed ones too.
  // Sticky ones are put back into normal flow for the duration of the capture;
  // fixed ones are tracked so each can be shown in exactly one frame.
  function scanPositionedElements() {
    const scope = state.scroller || document;
    for (const el of scope.querySelectorAll('*')) {
      if (state.fixed.has(el)) continue;
      const position = getComputedStyle(el).position;
      if (position === 'sticky') {
        state.sticky.push({ el, cssText: el.style.cssText });
        el.style.setProperty('position', 'relative', 'important');
        for (const side of ['top', 'right', 'bottom', 'left']) {
          el.style.setProperty(side, 'auto', 'important');
        }
      } else if (position === 'fixed' && !state.scroller) {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const middle = rect.top + rect.height / 2;
        state.fixed.set(el, {
          anchor: middle < window.innerHeight / 2 ? 'top' : 'bottom',
          value: el.style.getPropertyValue('visibility'),
          priority: el.style.getPropertyPriority('visibility'),
        });
      }
    }
  }

  // Top-anchored fixed elements (headers) appear only in the first frame and
  // bottom-anchored ones (footers, chat buttons) only in the last.
  function applyFixedVisibility(isFirst, isLast) {
    for (const [el, info] of state.fixed) {
      const show = (info.anchor === 'top' && isFirst) || (info.anchor === 'bottom' && isLast);
      if (show) {
        el.style.setProperty('visibility', info.value, info.priority);
      } else {
        el.style.setProperty('visibility', 'hidden', 'important');
      }
    }
  }

  function getScroll() {
    return state.scroller ? state.scroller.scrollTop : window.scrollY;
  }

  function setScroll(y) {
    if (state.scroller) state.scroller.scrollTop = y;
    else window.scrollTo(window.scrollX, y);
  }

  function metrics() {
    const viewportHeight = window.innerHeight;
    if (state.scroller) {
      const rect = state.scroller.getBoundingClientRect();
      return {
        maxScroll: Math.max(0, state.scroller.scrollHeight - state.scroller.clientHeight),
        step: Math.max(1, state.scroller.clientHeight),
        clipTop: Math.min(viewportHeight, Math.max(0, rect.top)),
      };
    }
    const root = document.scrollingElement || document.documentElement;
    return {
      maxScroll: Math.max(0, root.scrollHeight - viewportHeight),
      step: viewportHeight,
      clipTop: 0,
    };
  }

  window.__fullPageSnap = {
    async prepare() {
      if (state) this.restore();
      const scroller = findInnerScroller();
      state = {
        scroller,
        originalScroll: scroller ? scroller.scrollTop : window.scrollY,
        sticky: [],
        fixed: new Map(),
      };
      if (scroller) scroller.setAttribute(SCROLLER_ATTR, '');

      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = `
        * { scroll-behavior: auto !important; scroll-snap-type: none !important; }
        html, body, [${SCROLLER_ATTR}] { scrollbar-width: none !important; }
        html::-webkit-scrollbar, body::-webkit-scrollbar, [${SCROLLER_ATTR}]::-webkit-scrollbar {
          display: none !important;
        }
      `;
      document.documentElement.appendChild(style);

      scanPositionedElements();
      await nextPaint();
      return { viewportWidth: window.innerWidth, viewportHeight: window.innerHeight };
    },

    // Scrolls to `y`, lets the page settle, and reports where it actually ended up.
    async moveTo(y, isFirst) {
      setScroll(y);
      await nextPaint();
      await sleep(150); // give lazy-loaded content a moment to start rendering
      scanPositionedElements();

      const m = metrics();
      const actual = getScroll();
      const atEnd = actual >= m.maxScroll - 1;
      applyFixedVisibility(isFirst, atEnd);
      await nextPaint();
      return { y: actual, atEnd, ...m };
    },

    restore() {
      if (!state) return;
      document.getElementById(STYLE_ID)?.remove();
      for (const { el, cssText } of state.sticky) el.style.cssText = cssText;
      for (const [el, info] of state.fixed) {
        el.style.setProperty('visibility', info.value, info.priority);
      }
      state.scroller?.removeAttribute(SCROLLER_ATTR);
      setScroll(state.originalScroll);
      state = null;
    },
  };
})();
