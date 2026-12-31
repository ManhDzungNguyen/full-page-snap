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

  // Every element of the page, including those inside open shadow roots.
  function* allElements(root) {
    for (const el of root.querySelectorAll('*')) {
      yield el;
      if (el.shadowRoot) yield* allElements(el.shadowRoot);
    }
  }

  const HIDE = { visibility: 'hidden', opacity: '0', transition: 'none' };

  // Sticky elements would be repeated in every frame, and fixed ones too.
  // Sticky ones are put back into normal flow for the duration of the capture;
  // fixed ones are tracked so each can be shown in exactly one frame.
  function scanPositionedElements() {
    const scroller = state.scroller;
    for (const el of allElements(document)) {
      if (state.fixed.has(el) || state.seenSticky.has(el)) continue;
      const position = getComputedStyle(el).position;
      if (position === 'sticky') {
        // With an inner scroller, sticky elements outside it never move.
        if (scroller && !scroller.contains(el)) continue;
        state.seenSticky.add(el);
        state.sticky.push({ el, cssText: el.style.cssText });
        el.style.setProperty('position', 'relative', 'important');
        for (const side of ['top', 'right', 'bottom', 'left']) {
          el.style.setProperty(side, 'auto', 'important');
        }
      } else if (position === 'fixed') {
        // A fixed wrapper around the scrolling area is the page itself.
        if (scroller && el.contains(scroller)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const original = {};
        for (const name of Object.keys(HIDE)) {
          original[name] = [el.style.getPropertyValue(name), el.style.getPropertyPriority(name)];
        }
        state.fixed.set(el, {
          // Bars in the lower half belong to the end of the page; everything
          // else (headers, tall side panels) belongs to the start.
          anchor: rect.top >= window.innerHeight / 2 ? 'bottom' : 'top',
          original,
          hidden: false,
        });
      }
    }
  }

  // Top-anchored fixed elements (headers) appear only in the first frame and
  // bottom-anchored ones (footers, chat buttons) only in the last.
  // Opacity is set as well as visibility: a child can override visibility.
  function setFixedHidden(el, info, hidden) {
    if (info.hidden === hidden) return;
    info.hidden = hidden;
    for (const name of Object.keys(HIDE)) {
      if (hidden) el.style.setProperty(name, HIDE[name], 'important');
      else el.style.setProperty(name, ...info.original[name]);
    }
  }

  function applyFixedVisibility(isFirst, isLast) {
    for (const [el, info] of state.fixed) {
      const show = (info.anchor === 'top' && isFirst) || (info.anchor === 'bottom' && isLast);
      setFixedHidden(el, info, !show);
    }
  }

  // The colour behind the page, used where nothing is drawn in the result.
  function pageBackground() {
    const chain = [];
    for (let el = state.scroller; el; el = el.parentElement) chain.push(el);
    chain.push(document.body, document.documentElement);
    for (const el of chain) {
      if (!el) continue;
      const color = getComputedStyle(el).backgroundColor;
      if (color && color !== 'transparent' && !/,\s*0\)$/.test(color)) return color;
    }
    return '#ffffff';
  }

  function getScroll() {
    return state.scroller ? state.scroller.scrollTop : window.scrollY;
  }

  function setScroll(y) {
    if (state.scroller) state.scroller.scrollTop = y;
    else window.scrollTo(window.scrollX, y);
  }

  // `clip` is the part of the viewport that actually scrolls, in CSS pixels.
  // Everything outside it stays put and must be drawn only once.
  function metrics() {
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    if (state.scroller) {
      const el = state.scroller;
      const rect = el.getBoundingClientRect();
      const clamp = (value, max) => Math.min(max, Math.max(0, value));
      const left = clamp(rect.left + el.clientLeft, viewportWidth);
      const top = clamp(rect.top + el.clientTop, viewportHeight);
      const right = clamp(rect.left + el.clientLeft + el.clientWidth, viewportWidth);
      const bottom = clamp(rect.top + el.clientTop + el.clientHeight, viewportHeight);
      return {
        maxScroll: Math.max(0, el.scrollHeight - el.clientHeight),
        step: Math.max(1, Math.floor(bottom - top)),
        clip: { left, top, right, bottom },
      };
    }
    const root = document.scrollingElement || document.documentElement;
    return {
      maxScroll: Math.max(0, root.scrollHeight - viewportHeight),
      step: viewportHeight,
      clip: { left: 0, top: 0, right: viewportWidth, bottom: viewportHeight },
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
        seenSticky: new WeakSet(),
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
      return {
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        background: pageBackground(),
        pixelRatio: window.devicePixelRatio || 1,
      };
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
      for (const [el, info] of state.fixed) setFixedHidden(el, info, false);
      state.scroller?.removeAttribute(SCROLLER_ATTR);
      setScroll(state.originalScroll);
      state = null;
    },
  };
})();
