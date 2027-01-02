// Small IndexedDB wrapper shared by the service worker and the result page.
// "captures" holds one record per screenshot; "frames" holds the viewport
// images it was built from, keyed by [captureId, frameIndex].

const DB_NAME = 'full-page-snap';
const DB_VERSION = 1;
const KEEP_CAPTURES = 4;

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('captures', { keyPath: 'id' });
      db.createObjectStore('frames');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Runs one request against one store and resolves once the transaction commits.
async function run(storeName, mode, makeRequest) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const request = makeRequest(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const putFrame = (captureId, index, blob) =>
  run('frames', 'readwrite', (store) => store.put(blob, [captureId, index]));

export const getFrame = (captureId, index) =>
  run('frames', 'readonly', (store) => store.get([captureId, index]));

export const saveCapture = (capture) =>
  run('captures', 'readwrite', (store) => store.put(capture));

export const getCapture = (id) =>
  run('captures', 'readonly', (store) => store.get(id));

// Removes one capture and every frame it was built from.
export async function deleteCapture(id) {
  await run('captures', 'readwrite', (store) => store.delete(id));
  await run('frames', 'readwrite', (store) =>
    store.delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]))
  );
}

// Keeps the newest few captures (plus `currentId`) and deletes everything else,
// including frames left behind by captures that failed part-way.
export async function pruneCaptures(currentId) {
  const captures = await run('captures', 'readonly', (store) => store.getAll());
  captures.sort((a, b) => b.createdAt - a.createdAt);
  const keep = new Set(captures.slice(0, KEEP_CAPTURES).map((c) => c.id));
  keep.add(currentId);

  for (const capture of captures) {
    if (!keep.has(capture.id)) {
      await run('captures', 'readwrite', (store) => store.delete(capture.id));
    }
  }
  const frameKeys = await run('frames', 'readonly', (store) => store.getAllKeys());
  for (const key of frameKeys) {
    if (!keep.has(key[0])) {
      await run('frames', 'readwrite', (store) => store.delete(key));
    }
  }
}
