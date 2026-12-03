//this file uploads the queue'd reports once you connect back to wifi

import { getRecords, updateRecord } from './store.js';

const api = '/fieldapp/api/';

// The account must match before the outbox can leave the device.
async function send(path, options) {
  const response = await fetch(api + path, { ...options, cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (!response.ok) {
    const detail = response.status === 503 ? await response.json().catch(() => null) : null;
    throw Object.assign(new Error('Sync request failed'), { status: response.status, code: detail?.error });
  }
  return response;
}

export async function loadSetup() {
  return (await send('setup')).json();
}

async function uploadOutbox(setup) {
  setup ||= await loadSetup();
  // Local preview keeps its outbox on this device and never calls an upload endpoint.
  if (setup.preview) return { received: 0 };
  const queued = (await getRecords()).filter(item => item.owner === setup.owner && item.state === 'queued');
  let blocked = false;
  let received = 0;
  for (const entry of queued) {
    // The lease also protects browsers without Web Locks. It outlasts the maximum
    // request time for the metadata, eight photos, and the completion request.
    const lease = Date.now() + 300000;
    const item = await updateRecord(entry.id, current => {
      if (current?.state !== 'queued' || current.owner !== setup.owner ||
          current.lease > Date.now()) return;
      return { ...current, attempted: true, lease };
    });
    if (!item) continue;
    const finish = changes => updateRecord(item.id, current =>
      current?.lease === lease ? { ...current, ...changes, lease: 0 } : undefined);
    try {
      const attachments = item.attachments;
      await send('records', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Field-Owner': item.owner },
        body: JSON.stringify({ ...item.payload, photos: attachments.map(photo => photo.id) }),
      });
      for (const photo of attachments) {
        const body = new FormData();
        body.append('photo', photo.blob, 'field-photo.jpg');
        await send('revisions/' + item.payload.revision + '/photos/' + photo.id, { method: 'PUT', headers: { 'X-Field-Owner': item.owner }, body });
      }
      const { status } = await (await send('revisions/' + item.payload.revision + '/complete', { method: 'POST', headers: { 'X-Field-Owner': item.owner } })).json();
      // Discard local photo bytes only after the complete request confirms receipt.
      const saved = await finish({ state: 'received', reviewStatus: status, attachments: [],
        payload: { id: item.payload.id, revision: item.payload.revision, date: item.payload.date } });
      if (saved) received += 1;
    } catch (error) {
      if (![403, 409, 413, 422].includes(error.status)) {
        await finish({});
        throw error;
      }
      // Keep rejected uploads on the device so staff can investigate without losing the report.
      await finish({ state: 'blocked', errorStatus: error.status });
      blocked = true;
    }
  }
  return { received, blocked };
}

// A browser lock prevents simultaneous sync attempts from the page and service worker.
export function syncOutbox(setup) {
  const upload = () => uploadOutbox(setup);
  return navigator.locks ? navigator.locks.request('srca-field-sync', upload) : upload();
}
