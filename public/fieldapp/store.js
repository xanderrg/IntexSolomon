//this file 

// User data belongs in IndexedDB. The service worker cache is only for app files.
const opened = new Promise((resolve, reject) => {
  const request = indexedDB.open('srca-field', 2);
  request.onupgradeneeded = event => {
    if (event.oldVersion < 1) {
      request.result.createObjectStore('settings');
      request.result.createObjectStore('records', { keyPath: 'id' });
    }
    const sites = request.result.createObjectStore('sites', { keyPath: 'id' });
    sites.createIndex('owner', 'owner');
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function access(store, mode, operation) {
  const db = await opened;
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
  const db = await opened;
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
