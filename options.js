import { loadSettings, saveSettings, cleanDirectory } from './settings.js';

const $ = (id) => document.getElementById(id);
if (new URLSearchParams(location.search).has('embed')) {
  document.documentElement.classList.add('is-embedded');
}
const settings = await loadSettings();

let statusTimer;
async function save(patch) {
  Object.assign(settings, patch);
  await saveSettings(patch);
  $('status').textContent = 'Saved.';
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => ($('status').textContent = 'Changes save automatically.'), 1500);
}

function markSegmented(group, value) {
  for (const option of group.querySelectorAll('.opt')) {
    const on = option.dataset.value === value;
    option.classList.toggle('is-on', on);
    option.setAttribute('aria-pressed', String(on));
  }
}

// Segmented controls bound to a setting.
for (const group of document.querySelectorAll('.seg[data-setting]')) {
  const key = group.dataset.setting;
  markSegmented(group, settings[key]);
  group.addEventListener('click', (event) => {
    const option = event.target.closest('.opt');
    if (!option) return;
    markSegmented(group, option.dataset.value);
    save({ [key]: option.dataset.value });
  });
}

// Switches bound to a setting.
for (const button of document.querySelectorAll('.switch-row[data-setting]')) {
  const key = button.dataset.setting;
  const show = () => {
    button.setAttribute('aria-checked', String(settings[key]));
    button.querySelector('.switch-state').textContent = settings[key] ? 'On' : 'Off';
  };
  show();
  button.addEventListener('click', async () => {
    await save({ [key]: !settings[key] });
    show();
  });
}

$('pdf-paper').value = settings.pdfPaper;
$('pdf-paper').addEventListener('change', (event) => save({ pdfPaper: event.target.value }));

$('directory').value = settings.directory;
$('directory').addEventListener('change', (event) => {
  event.target.value = cleanDirectory(event.target.value);
  save({ directory: event.target.value });
});

// Theme lives in localStorage (see theme.js) so it applies before first paint.
const themeGroup = $('theme-options');
markSegmented(themeGroup, window.fullPageSnapTheme.get());
themeGroup.addEventListener('click', (event) => {
  const option = event.target.closest('.opt');
  if (!option) return;
  window.fullPageSnapTheme.set(option.dataset.value);
  markSegmented(themeGroup, option.dataset.value);
});
document.addEventListener('themechange', () =>
  markSegmented(themeGroup, window.fullPageSnapTheme.get())
);

const version = globalThis.chrome?.runtime?.getManifest?.().version;
if (version) $('version').textContent = `Version ${version}`;
