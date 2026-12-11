/* IndexedDB 頁面儲存：關閉或重新整理後，已掃描頁面仍保留 */
(function (root) {
  'use strict';
  const DB_NAME = 'pdf-scanner';
  const STORE = 'pages';
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function tx(mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const store = t.objectStore(STORE);
      const result = fn(store);
      t.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('交易中止'));
    });
  }

  const PageStore = {
    async all() {
      const list = await tx('readonly', s => s.getAll());
      return (list || []).sort((a, b) => a.order - b.order);
    },
    put(page) { return tx('readwrite', s => s.put(page)); },
    async putMany(pages) {
      return tx('readwrite', s => { pages.forEach(p => s.put(p)); });
    },
    remove(id) { return tx('readwrite', s => s.delete(id)); },
    clear() { return tx('readwrite', s => s.clear()); },
  };

  root.PageStore = PageStore;
})(typeof globalThis !== 'undefined' ? globalThis : this);
