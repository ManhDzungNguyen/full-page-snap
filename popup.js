// Opened by the toolbar icon (or its shortcut). Starts a capture of the
// current tab and shows how far it is; the service worker does the work, so
// the capture carries on if this popup is closed.
const BARS = 20;
const $ = (id) => document.getElementById(id);

for (let i = 0; i < BARS; i++) $('bars').appendChild(document.createElement('span'));

let cancelling = false;

function showCancelled() {
  $('text').textContent = 'Capture cancelled. Nothing was saved.';
  $('percent').textContent = '';
  for (const id of ['bars', 'split', 'hint', 'cancel']) $(id).hidden = true;
  setTimeout(() => window.close(), 1500);
}

function show({ percent = 0, images = 1, error }) {
  if (error) {
    $('text').textContent = `Error: ${error}`;
    $('text').classList.add('is-error');
    $('percent').textContent = '';
    $('hint').hidden = true;
    return;
  }
  if (!cancelling) $('text').textContent = 'Capturing the page';
  $('percent').textContent = `${percent}%`;
  const filled = Math.round((percent / 100) * BARS);
  [...$('bars').children].forEach((bar, i) => bar.classList.toggle('is-done', i < filled));
  $('split').hidden = images < 2;
  $('split').textContent =
    `Note: this page is too tall for one image. It will be split into ${images} images.`;
}

async function start() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    show({ error: 'No tab to capture. Open a web page and try again.' });
    return;
  }
  chrome.runtime.onMessage.addListener((message) => {
    if (message.tabId !== tab.id) return;
    if (message.type === 'progress') show(message);
    if (message.type === 'cancelled') showCancelled();
    // The result opens in a new tab; when it opens in the background
    // (automatic download) this popup has to close itself.
    if (message.type === 'done') window.close();
  });
  const reply = await chrome.runtime.sendMessage({ type: 'capture', tabId: tab.id });
  if (reply) show(reply);
  if (reply?.error) return;

  // Cancelling stops the scrolling, puts the page back and keeps nothing.
  $('cancel').disabled = false;
  $('cancel').addEventListener('click', () => {
    cancelling = true;
    $('cancel').disabled = true;
    $('text').textContent = 'Cancelling the capture';
    chrome.runtime.sendMessage({ type: 'cancel', tabId: tab.id });
  });
}

start().catch((error) => show({ error: String(error?.message || error) }));
