// Uploads queued sites before their dependent reports. Keeps a report and its attachments on the device until the server confirms completion.

// Upload submitted reports only when Sync now is pressed.

import { getLocalSites, putLocalSite, getRecords, updateRecord } from './store.js';

const api = '/fieldapp/api/';

// The account must match before the outbox can leave the device.
async function send(path, options) {
  const response = await fetch(api + path, { ...options, cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (!response.ok) {
    const detail = response.headers.get('content-type')?.includes('application/json')
      ? await response.json().catch(() => null) : null;
    throw Object.assign(new Error('Sync request failed'), { status: response.status, code: detail?.error });
  }
  return response;
}

export async function loadSetup() {
  return (await send('setup')).json();
}

// Read current byte-array attachments and support previously saved Blob attachments.
function savedPhotoBytes(photo) {
  if (photo.bytes instanceof ArrayBuffer) return Promise.resolve(photo.bytes);
  if (!(photo.blob instanceof Blob)) return Promise.resolve(null);

  // Older reports stored Blobs. Bound the read so a stale attachment cannot stall the queue.
  return new Promise(resolve => {
    const reader = new FileReader();
    const timeout = setTimeout(() => reader.abort(), 10000);
    reader.onloadend = () => {
      clearTimeout(timeout);
      resolve(reader.result);
    };
    try {
      reader.readAsArrayBuffer(photo.blob);
    } catch {
      clearTimeout(timeout);
      resolve(null);
    }
  });
}

// Reconcile newly created sites before uploading dependent reports and their attachments.
async function uploadOutbox(setup) {
  // Local preview keeps its outbox on this device and never calls an upload endpoint.
  if (setup.preview) return { received: 0 };
  // Upload locally created sites first so reports can use their assigned server IDs.
  const sites = new Map((await getLocalSites(setup.owner)).map(site => [site.id, site]));
  let sitesReceived = 0;
  let siteFailure;
  // Create sites first so each dependent report can use the server's site ID.
  for (const site of sites.values()) {
    if (site.serverId) continue;
    try {
      const response = await send(site.kind === 'business' ? 'businesses' : 'projects', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Field-Owner': setup.owner },
        body: JSON.stringify(site.creation),
      });
      const created = await response.json();
      const serverId = String(created.id);
      if (!/^[1-9][0-9]{0,17}$/.test(serverId)) throw new Error('Invalid site receipt');
      await putLocalSite({ ...site, serverId });
      site.serverId = serverId;
      sitesReceived += 1;
    } catch (error) {
      if (error.status === 401 || error.status === 403) throw error;
      siteFailure = error.code === 'field_business_pillar_missing'
        ? 'A business is still on this device. Ask an administrator to add the Job Creation pillar.'
        : 'Some sites and their reports are still on this device. Check your connection and retry sync.';
    }
  }
  const records = (await getRecords()).filter(item => item.owner === setup.owner);
  // Clear old receipts created by earlier app versions.
  for (const item of records.filter(item => item.state === 'received')) {
    await updateRecord(item.id, current =>
      current?.owner === setup.owner && current.state === 'received' ? null : undefined);
  }
  const eligible = item => item && ['queued', 'blocked'].includes(item.state);
  const queued = records.filter(eligible);
  let blocked = false;
  let received = 0;
  let failure;
  for (const entry of queued) {
    // The lease also protects browsers without Web Locks. It outlasts the maximum
    // request time for the metadata, eight photos, and the completion request.
    const lease = Date.now() + 300000;
    const item = await updateRecord(entry.id, current => {
      if (!eligible(current) || current.owner !== setup.owner ||
          current.lease > Date.now()) return;
      return { ...current, state: 'queued', attempted: true, lease };
    });
    if (!item) continue;
    // Only the worker holding this lease can update this revision or remove its local copy.
    const finish = changes => updateRecord(item.id, current =>
      current?.owner === setup.owner && current.state === 'queued' && current.lease === lease &&
      current.payload.revision === item.payload.revision
        ? changes === null ? null : { ...current, ...changes, lease: 0 } : undefined);
    let step = 'report';
    try {
      const currentSite = sites.get(item.payload.workId);
      const workId = currentSite?.serverId || item.payload.workId;
      if (!/^[1-9][0-9]{0,17}$/.test(workId)) {
        await finish({ errorCode: 'site_pending', errorStep: 'site' });
        continue;
      }
      // Register the report and its expected photo IDs before sending the image bytes.
      const attachments = item.attachments;
      await send('records', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Field-Owner': item.owner },
        body: JSON.stringify({ ...item.payload, workId, photos: attachments.map(photo => photo.id) }),
      });
      // Read each photo from local storage and upload it under its stable ID so retries can reuse the same attachment.
      step = 'photo';
      for (const photo of attachments) {
        const bytes = await savedPhotoBytes(photo);
        if (!bytes?.byteLength) {
          throw Object.assign(new Error('Saved photo bytes are unavailable'), { code: 'field_saved_photo_unreadable' });
        }
        await send('revisions/' + item.payload.revision + '/photos/' + photo.id, {
          method: 'PUT', headers: { 'Content-Type': 'image/jpeg', 'X-Field-Owner': item.owner },
          body: bytes,
        });
      }
      // Ask the server to verify all attachments before it makes the revision available for review.
      step = 'completion';
      const { status } = await (await send('revisions/' + item.payload.revision + '/complete', { method: 'POST', headers: { 'X-Field-Owner': item.owner } })).json();
      // Keep the local entry until the server confirms a complete revision.
      if (!['pending', 'conflict', 'superseded', 'approved', 'rejected'].includes(status)) {
        throw new Error('Invalid sync receipt');
      }
      if (await finish(null) === null) received += 1;
    } catch (error) {
      const details = { errorStatus: error.status, errorCode: error.code, errorStep: step };
      // Keep other failures in the retry queue. An expired session stops this sync pass.
      if (![403, 409, 413, 422].includes(error.status)) {
        await finish(details);
        if (error.status === 401) throw error;
        failure ||= error;
        continue;
      }
      // Keep rejected uploads on the device so staff can investigate without losing the report.
      await finish({ ...details, state: 'blocked' });
      blocked = true;
    }
  }
  return { received, blocked, failure, sitesReceived, siteFailure };
}

// Prevent simultaneous manual sync attempts from separate tabs.
export function syncOutbox(setup) {
  const upload = () => uploadOutbox(setup);
  return navigator.locks ? navigator.locks.request('srca-field-sync', upload) : upload();
}
