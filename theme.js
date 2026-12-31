// Loaded in <head> so the saved theme applies before the first paint.
// No saved choice means "system": CSS then follows prefers-color-scheme.
// A page can offer a #theme button (cycles the three choices) or call
// window.fullPageSnapTheme directly.
(() => {
  const KEY = 'theme';
  const ORDER = ['system', 'dark', 'light'];
  const LABELS = { system: 'Theme: System', dark: 'Theme: Dark', light: 'Theme: Light' };
  const icon = (body) => `<svg viewBox="0 0 20 20" aria-hidden="true">${body}</svg>`;
  const ICONS = {
    system: icon('<rect x="3" y="4" width="14" height="9"/><path d="M7 16.5h6M10 13v3.5"/>'),
    dark: icon('<path d="M16 11.5A6.5 6.5 0 1 1 8.5 4a5 5 0 0 0 7.5 7.5z"/>'),
    light: icon(
      '<circle cx="10" cy="10" r="3.5"/>' +
        '<path d="M10 2v2M10 16v2M2 10h2M16 10h2M4.3 4.3l1.5 1.5M14.2 14.2l1.5 1.5M4.3 15.7l1.5-1.5M14.2 5.8l1.5-1.5"/>'
    ),
  };

  // The button shows the current choice as an icon; the words are in its label.
  const show = (button) => {
    const theme = get();
    button.innerHTML = ICONS[theme];
    button.title = `${LABELS[theme]}. Click to switch.`;
    button.setAttribute('aria-label', button.title);
  };

  const get = () => {
    const saved = localStorage.getItem(KEY);
    return ORDER.includes(saved) ? saved : 'system';
  };

  const apply = (theme) => {
    if (theme === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  };

  const set = (theme) => {
    if (!ORDER.includes(theme)) return;
    if (theme === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
    apply(theme);
  };

  apply(get());
  window.fullPageSnapTheme = { get, set };

  // Keep every open extension page in step when the theme changes in one.
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY) return;
    apply(get());
    const button = document.getElementById('theme');
    if (button) show(button);
    document.dispatchEvent(new Event('themechange'));
  });

  document.addEventListener('DOMContentLoaded', () => {
    const button = document.getElementById('theme');
    if (!button) return;
    show(button);
    button.addEventListener('click', () => {
      set(ORDER[(ORDER.indexOf(get()) + 1) % ORDER.length]);
      show(button);
    });
  });
})();
