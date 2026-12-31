// Loaded in <head> so the saved theme applies before the first paint.
// No saved choice means "system": CSS then follows prefers-color-scheme.
// A page can offer a #theme button (cycles the three choices) or call
// window.fullPageSnapTheme directly.
(() => {
  const KEY = 'theme';
  const ORDER = ['system', 'dark', 'light'];
  const LABELS = { system: 'Theme: System', dark: 'Theme: Dark', light: 'Theme: Light' };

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
    if (button) button.textContent = LABELS[get()];
    document.dispatchEvent(new Event('themechange'));
  });

  document.addEventListener('DOMContentLoaded', () => {
    const button = document.getElementById('theme');
    if (!button) return;
    button.textContent = LABELS[get()];
    button.addEventListener('click', () => {
      set(ORDER[(ORDER.indexOf(get()) + 1) % ORDER.length]);
      button.textContent = LABELS[get()];
    });
  });
})();
