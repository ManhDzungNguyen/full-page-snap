import { putFrame, saveCapture, pruneCaptures, deleteCapture } from './db.js';
import { loadSettings } from './settings.js';
import { imageCount } from './limits.js';

// Chrome allows at most two captureVisibleTab calls per second.
const MIN_CAPTURE_INTERVAL_MS = 600;
// Safety cap for endlessly growing pages (infinite scroll).
const MAX_FRAMES = 120;

const busyTabs = new Set();
const progressByTab = new Map(); // tabId -> { percent, images }, for the popup
const cancelRequests = new Set(); // tabIds whose capture the user cancelled
const CANCELLED = Symbol('cancelled');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The popup asks for a capture of its tab. If one is already running there,
// it gets the current progress instead of starting a second one.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'cancel') {
    if (busyTabs.has(message.tabId)) cancelRequests.add(message.tabId);
    sendResponse({});
    return;
  }
  if (message?.type !== 'capture') return;
  const running = progressByTab.get(message.tabId);
  if (running) {
    sendResponse(running);
    return;
  }
  chrome.tabs.get(message.tabId).then(
    (tab) => {
      captureFullPage(tab);
      sendResponse({ percent: 0, images: 1 });
    },
    () => sendResponse({ error: 'The tab was closed before the capture started.' })
  );
  return true; // the response is sent asynchronously
});

// Tells the popup, if it is still open, how the capture is going.
function notify(tabId, type, detail = {}) {
  chrome.runtime.sendMessage({ type, tabId, ...detail }).catch(() => {
    // The popup is closed; nobody is listening.
  });
}

async function setProgress(tabId, percent, images) {
  const progress = { percent, images };
  progressByTab.set(tabId, progress);
  notify(tabId, 'progress', progress);
  await setBadge(tabId, `${percent}%`);
}

// Calls a method of window.__fullPageSnap in the page and returns its result.
async function callPage(tabId, method, ...args) {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (method, args) => {
      try {
        return { value: await window.__fullPageSnap[method](...args) };
      } catch (error) {
        return { error: String(error?.message || error) };
      }
    },
    args: [method, args],
  });
  const result = injection?.result;
  if (!result) throw new Error('The page did not respond.');
  if (result.error) throw new Error(result.error);
  return result.value;
}

async function setBadge(tabId, text) {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#d97757' });
    await chrome.action.setBadgeText({ tabId, text });
  } catch {
    // The tab may have been closed; the badge is only cosmetic.
  }
}

async function captureFullPage(tab) {
  if (!tab?.id || busyTabs.has(tab.id)) return;
  busyTabs.add(tab.id);

  const tabId = tab.id;
  const id = crypto.randomUUID();
  let injected = false;
  let resultUrl;
  let openInBackground = false;

  try {
    await setProgress(tabId, 0, 1);
    await pruneCaptures(id);

    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      injected = true;
    } catch {
      throw new Error(
        'Chrome blocks extensions on this page (chrome:// pages, the Chrome Web Store ' +
          'and a few other protected pages). Open a regular web page and capture again.'
      );
    }

    const { viewportWidth, viewportHeight, background, pixelRatio } = await callPage(tabId, 'prepare');
    const frames = [];
    let y = 0;
    let lastCaptureAt = 0;
    let reachedEnd = false;

    for (let i = 0; i < MAX_FRAMES; i++) {
      if (cancelRequests.has(tabId)) throw CANCELLED;
      const pos = await callPage(tabId, 'moveTo', y, i === 0);
      // The page could not scroll any further than the previous frame.
      if (i > 0 && pos.y <= frames[i - 1].y) {
        reachedEnd = true;
        break;
      }

      const wait = MIN_CAPTURE_INTERVAL_MS - (Date.now() - lastCaptureAt);
      if (wait > 0) await sleep(wait);
      if (cancelRequests.has(tabId)) throw CANCELLED;

      const [activeTab] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
      if (activeTab?.id !== tabId) {
        throw new Error(
          'The tab was switched away during the capture. Capture again and keep the tab in front until it finishes.'
        );
      }
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      lastCaptureAt = Date.now();

      const blob = await (await fetch(dataUrl)).blob();
      await putFrame(id, i, blob);
      frames.push({ y: pos.y, clip: pos.clip });

      const progress = Math.min(1, (pos.y + pos.step) / (pos.maxScroll + pos.step));
      // How many images the finished page will be split into, from its size so far.
      const images = imageCount(
        Math.round(viewportWidth * pixelRatio),
        Math.round((pos.maxScroll + viewportHeight) * pixelRatio)
      );
      await setProgress(tabId, Math.round(progress * 100), images);

      if (pos.atEnd) {
        reachedEnd = true;
        break;
      }
      y = pos.y + pos.step;
    }

    await saveCapture({
      id,
      createdAt: Date.now(),
      url: tab.url || '',
      title: tab.title || '',
      tabId, // so deleting the screenshot can return to this tab
      viewportWidth,
      viewportHeight,
      background,
      frames,
      truncated: !reachedEnd,
    });
    // With automatic downloads the result page opens in the background,
    // saves the file and closes itself.
    openInBackground = (await loadSettings()).autoDownload;
    resultUrl = chrome.runtime.getURL(`result.html?id=${id}${openInBackground ? '&auto=1' : ''}`);
  } catch (error) {
    if (error === CANCELLED) {
      // Cancelled by the user: keep nothing and open nothing.
      await deleteCapture(id).catch(console.error);
    } else {
      console.error(error);
      const message = String(error?.message || error);
      resultUrl = chrome.runtime.getURL(`result.html?error=${encodeURIComponent(message)}`);
    }
  } finally {
    if (injected) {
      try {
        await callPage(tabId, 'restore');
      } catch {
        // The page navigated or closed; nothing left to restore.
      }
    }
    await setBadge(tabId, '');
    busyTabs.delete(tabId);
    progressByTab.delete(tabId);
    cancelRequests.delete(tabId);
  }

  if (!resultUrl) {
    notify(tabId, 'cancelled');
    return;
  }

  try {
    await chrome.tabs.create({
      url: resultUrl,
      index: tab.index + 1,
      openerTabId: tabId,
      active: !openInBackground,
    });
  } catch {
    // The captured tab was closed in the meantime.
    await chrome.tabs.create({ url: resultUrl, active: !openInBackground });
  }
  notify(tabId, 'done');
}
