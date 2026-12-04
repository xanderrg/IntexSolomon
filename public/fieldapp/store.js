// Owns IndexedDB access for profiles, records, and offline sites. Upgrades existing storage in place and resolves writes after transactions commit.

// User data belongs in IndexedDB. The service worker cache is only for app files.
let opening;
// Reuse the database connection within this tab and release it when another tab needs a schema upgrade.
function openStorage() {
  if (opening) return opening;
  const attempt = new Promise((resolve, reject) => {
    const request = indexedDB.open('srca-field', 3);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new DOMException('Another tab is holding the field database open.', 'StorageUpgradeBlocked'));
    };
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
      if (!db.objectStoreNames.contains('records')) db.createObjectStore('records', { keyPath: 'id' });
      const sites = db.objectStoreNames.contains('sites')
        ? request.transaction.objectStore('sites') : db.createObjectStore('sites', { keyPath: 'id' });
      if (!sites.indexNames.contains('owner')) sites.createIndex('owner', 'owner');
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); return; }
      const release = () => {
        db.close();
        if (opening === attempt) opening = null;
      };
      db.onversionchange = release;
      db.onclose = release;
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
  opening = attempt;
  attempt.catch(() => { if (opening === attempt) opening = null; });
  return attempt;
}

// Resolve reads and writes when the transaction completes so callers can rely on the result being committed.
async function access(store, mode, operation) {
  const db = await openStorage();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = operation(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error || request?.error);
  });
}

// Keep the server ID mapping so older drafts can still reference their local site.
export const getLocalSites = owner => access('sites', 'readonly', store => store.index('owner').getAll(owner));
export const putLocalSite = site => access('sites', 'readwrite', store => store.put(site));

export const getProfile = () => access('settings', 'readonly', store => store.get('profile'));
export const putProfile = profile => access('settings', 'readwrite', store => store.put(profile, 'profile'));
export const getRecord = id => access('records', 'readonly', store => store.get(id));
export const getRecords = () => access('records', 'readonly', store => store.getAll());
export const putRecord = record => access('records', 'readwrite', store => store.put(record));

// Update atomically. Return null to delete the record or undefined to leave it alone.
export async function updateRecord(id, change) {
  const db = await openStorage();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('records', 'readwrite');
    const store = transaction.objectStore('records');
    const request = store.get(id);
    let updated;
    request.onsuccess = () => {
      updated = change(request.result);
      if (updated === null) store.delete(id);
      else if (updated !== undefined) store.put(updated);
    };
    transaction.oncomplete = () => resolve(updated);
    transaction.onabort = () => reject(transaction.error);
  });
}
