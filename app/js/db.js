// Tiny IndexedDB wrapper. Everything the app knows lives on the device.
const DB_NAME = 'mp4home';
const DB_VERSION = 1;
export const STORES = ['titles', 'files', 'progress', 'ratings', 'history', 'sources', 'settings', 'meta'];

let dbPromise;
function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx(store, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then(r => { result = r; });
    t.oncomplete = () => resolve(result && result.__req ? result.__req.result : result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}
const wrap = req => ({ __req: req });

export const db = {
  get: (store, key) => tx(store, 'readonly', s => wrap(s.get(key))),
  put: (store, key, value) => tx(store, 'readwrite', s => { s.put(value, key); }),
  del: (store, key) => tx(store, 'readwrite', s => { s.delete(key); }),
  clear: store => tx(store, 'readwrite', s => { s.clear(); }),
  all: store => tx(store, 'readonly', s => {
    const out = [];
    const req = s.openCursor();
    req.onsuccess = () => { const c = req.result; if (c) { out.push([c.key, c.value]); c.continue(); } };
    return out;
  }),
  values: async store => (await db.all(store)).map(([, v]) => v),
  putMany: (store, entries) => tx(store, 'readwrite', s => { for (const [k, v] of entries) s.put(v, k); }),
};

export async function getSetting(key, fallback = null) {
  const v = await db.get('settings', key);
  return v === undefined ? fallback : v;
}
export const setSetting = (key, value) => db.put('settings', key, value);
