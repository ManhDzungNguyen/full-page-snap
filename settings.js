// User options, shared by the service worker, the result page and the options
// page. Stored in chrome.storage.sync; outside an extension (when a page is
// opened from a plain web server for testing) it falls back to localStorage.

export const DEFAULTS = {
  format: 'png', // 'png' | 'jpeg' — the primary download and the auto-download format
  pdfPaper: 'fit', // 'fit' or a key of PAPER
  directory: '', // folder below the browser's downloads folder
  saveAs: false,
  autoDownload: false,
  fitCopy: true,
};

// Paper sizes in PDF points (1/72 inch): [width, height].
export const PAPER = {
  'a4-portrait': [595.28, 841.89],
  'a4-landscape': [841.89, 595.28],
  'letter-portrait': [612, 792],
  'letter-landscape': [792, 612],
};

const area = globalThis.chrome?.storage?.sync;

function loadLocal() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('settings') || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export async function loadSettings() {
  return area ? { ...DEFAULTS, ...(await area.get(DEFAULTS)) } : loadLocal();
}

export async function saveSettings(patch) {
  if (area) return area.set(patch);
  localStorage.setItem('settings', JSON.stringify({ ...loadLocal(), ...patch }));
}

// Keeps letters, numbers, dashes, underscores and slashes; drops empty parts.
export function cleanDirectory(value) {
  return value
    .replace(/\\/g, '/')
    .replace(/[^A-Za-z0-9_\-/]/g, '')
    .split('/')
    .filter(Boolean)
    .join('/');
}
