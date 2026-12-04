// Field form and saved reports interface. Loads the local staff profile, captures report details and consent, and queues work for manual sync.

import { getProfile, putProfile, getLocalSites, putLocalSite, getRecords, getRecord, putRecord, updateRecord } from './store.js';
import { loadSetup, syncOutbox } from './sync.js';
import { attachSitePicker } from './sites.js';

const $ = selector => document.querySelector(selector);
const status = $('#field-status');
const login = $('#sign-in');
const retryWorkspace = $('#retry-workspace');
const form = $('#field-form');
const params = new URLSearchParams(location.search);
let profile;
let registration;
let syncing;
let flushDraft = async () => {};

// Check the local profile’s offline authorization deadline independently of the online session.
function offlineReady() {
  return Boolean(profile && profile.readyUntil > Date.now());
}

// Show who signed in and whether the current browser has been prepared for offline work.
function showReadiness() {
  const sessionActive = offlineReady() && profile.sessionUntil > Date.now();
  login.hidden = sessionActive || Boolean(profile?.preview) || (!navigator.onLine && offlineReady());
  const greeting = $('#saved-greeting');
  const showGreeting = Boolean(profile?.name && (sessionActive || (offlineReady() && (!navigator.onLine || profile.preview))));
  greeting.hidden = !showGreeting;
  greeting.textContent = showGreeting ? 'Hello, ' + profile.name : '';
  const identity = $('#field-identity');
  identity.hidden = !offlineReady() || profile.preview;
  identity.textContent = sessionActive
    ? profile.name + ' logged in. Session active until ' + new Date(profile.sessionUntil).toLocaleString() + '.'
    : offlineReady() && !profile.preview ? 'Offline profile: ' + profile.name + '.' : '';
  status.textContent = offlineReady()
    ? 'Ready offline through ' + new Date(profile.readyUntil).toLocaleDateString()
    : 'Sign in online to prepare this phone for offline work.';
  if (profile?.preview) status.textContent += ' Local preview. Records never leave this browser.';
  if (offlineReady() && !registration?.active && !navigator.serviceWorker?.controller) {
    status.textContent = 'Offline setup is incomplete. Open the app on Wi-Fi again.';
  }
}

const panel = $('#saved-panel');
const menu = $('#saved-toggle');
const syncButton = $('#sync');
const savedStatus = $('#saved-status');

// Read this employee’s local reports and display drafts separately from reports waiting to upload.
async function renderSaved() {
  const records = (await getRecords()).filter(record => record.owner === profile?.owner && record.state !== 'received');
  syncButton.hidden = !profile || profile.preview;
  $('#sign-out').hidden = !offlineReady() || profile.preview;
  for (const [drafts, selector, emptyMessage] of [
    [true, '#saved-drafts', 'No drafts.'],
    [false, '#saved-submitted', 'No reports waiting to sync.'],
  ]) {
    const list = $(selector);
    list.replaceChildren();
    const entries = records.filter(record => (record.state === 'draft') === drafts);
    if (!entries.length) {
      const empty = document.createElement('li');
      empty.textContent = emptyMessage;
      list.append(empty);
    }
    for (const record of entries) {
      const row = document.createElement('li');
      const uploading = record.lease > Date.now();
      const states = {
        draft: 'Draft', blocked: ({
          403: 'Access denied',
          409: 'Upload conflict',
          413: 'Report or photo too large',
          422: 'Report details need correction',
        })[record.errorStatus] || 'Needs staff help',
        queued: uploading ? 'Syncing' : 'Waiting to sync',
      };
      const retryReason = {
        site_pending: 'Waiting for the selected site to sync',
        field_link_missing: 'Site or staff link needs administrator attention',
        field_photo_storage_unavailable: 'Photo storage unavailable',
        field_photo_body_invalid: 'Server could not read the photo upload',
        field_saved_photo_unreadable: 'Browser could not read a saved photo',
      }[record.errorCode] || ({
        photo: 'Photo upload unfinished',
        completion: 'Server confirmation unfinished',
        report: 'Report upload unfinished',
      })[record.errorStep];
      const label = record.state === 'queued' && !uploading && retryReason
        ? [retryReason, record.errorStatus && `HTTP ${record.errorStatus}`].filter(Boolean).join(' · ')
        : states[record.state];
      row.textContent = offlineReady() ? record.workName + ' · ' + label : label;
      if (offlineReady() && ['draft', 'queued', 'blocked'].includes(record.state) && !uploading) {
        const link = document.createElement('a');
        link.textContent = drafts ? 'Continue' : 'Edit';
        link.href = '/fieldapp/?draft=' + encodeURIComponent(record.id);
        link.addEventListener('click', async event => {
          event.preventDefault();
          try {
            await flushDraft();
            location.assign(link.href);
          } catch {
            $('#saved-status').textContent = 'Wait for photos to finish processing or resolve the draft save error.';
          }
        });
        row.append(' · ', link);
        if (drafts) {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.textContent = 'Delete';
          remove.setAttribute('aria-label', 'Delete draft for ' + record.workName);
          remove.addEventListener('click', () => deleteDraft(record, remove));
          row.append(' ', remove);
        }
      }
      list.append(row);
    }
  }
}

// Verify the draft belongs to the signed-in worker before deleting it from local storage.
async function deleteDraft(record, button) {
  if (!offlineReady() || profile.owner !== record.owner) return;
  if (!window.confirm('Delete the draft for “' + record.workName + '” and its saved photos? This cannot be undone.')) return;
  button.disabled = true;
  try {
    // Check ownership and state inside the same transaction as deletion.
    const deleted = await updateRecord(record.id, current =>
      current?.owner === record.owner && current.state === 'draft' ? null : undefined);
    if (deleted === null && params.get('draft') === record.id) {
      location.replace('/fieldapp/#saved');
      return;
    }
    await renderSaved();
    savedStatus.textContent = deleted === null ? 'Draft deleted.' : 'This report is no longer a draft.';
    $('#saved-close').focus();
  } catch {
    savedStatus.textContent = 'Could not delete the draft. Try again.';
  } finally {
    button.disabled = false;
  }
}

// Open the report drawer and populate its two lists from local storage.
async function openSaved() {
  // Open over the current form. Keep its fields and any in-progress photo processing intact.
  if (!panel.open) panel.showModal();
  menu.setAttribute('aria-expanded', 'true');
  try {
    await renderSaved();
  } catch {
    $('#saved-status').textContent = 'Could not read saved reports from this device.';
  }
}

// Refresh site assignments and session state, and upload only when requested by the sync button.
async function refreshWorkspace({ upload = false } = {}) {
  if (syncing) return syncing;
  syncing = (async () => {
    const originalOwner = profile?.owner;
    let result;
    try {
      const setup = await loadSetup();
      if (setup.preview && profile?.owner === setup.owner) {
        setup.works.push(...profile.works.filter(site => site.previewSite));
      }
      profile = setup;
      await putProfile(setup);
      showReadiness();
      retryWorkspace.hidden = true;
      if (form && originalOwner && originalOwner !== setup.owner) {
        location.replace('/fieldapp/');
        return;
      }
      if (upload) {
        result = await syncOutbox(setup);
        if (result.failure) throw result.failure;
        if (result.blocked) status.textContent += ' Some reports need attention and are still on this device.';
      }
    } catch (error) {
      showReadiness();
      if (error.status === 401 || error.status === 403) {
        if (profile) {
          profile = { ...profile, sessionUntil: 0 };
          await putProfile(profile);
        }
        showReadiness();
        login.hidden = false;
        status.textContent = error.status === 403
          ? 'Your account does not have field access. Contact your administrator.'
          : 'Your session has ended. Sign in to continue.';
        if (error.status === 403 && profile) {
          profile = { ...profile, readyUntil: 0, works: [] };
          await putProfile(profile);
          if (form) form.hidden = true;
        }
      } else if (error.code === 'field_link_missing') {
        status.textContent = 'Report kept on this device. Ask an administrator to link your staff account or site to the shared database, then retry sync.';
      } else if (error.code === 'field_photo_storage_unavailable') {
        status.textContent = 'Photo storage is unavailable. Your report and photos are still on this device. Retry sync later.';
      } else {
        login.hidden = true;
        retryWorkspace.hidden = false;
        status.textContent = error.code === 'field_database_setup'
          ? 'Signed in, but the field database is missing required tables or permissions. Contact your administrator.'
          : 'Could not finish syncing. Your unsynced reports are still on this device.';
      }
    }
    if (panel.open) {
      await renderSaved();
      savedStatus.textContent = status.textContent;
    }
    return result;
  })().finally(() => { syncing = null; });
  return syncing;
}

// Disable repeated taps during a sync and summarize the resulting receipt and error states.
async function syncNow() {
  if (syncButton.disabled) return;
  syncButton.disabled = true;
  syncButton.textContent = 'Syncing…';
  savedStatus.textContent = 'Checking saved reports…';
  try {
    // An automatic workspace refresh may already be running. Wait for it, then
    // start a separate request that explicitly authorizes uploading the queue.
    if (syncing) await syncing;
    const result = await refreshWorkspace({ upload: true });
    if (!result) return;
    const records = (await getRecords()).filter(record => record.owner === profile?.owner);
    const messages = [];
    if (result.sitesReceived) messages.push(`${result.sitesReceived} ${result.sitesReceived === 1 ? 'site' : 'sites'} synced.`);
    if (result.siteFailure) messages.push(result.siteFailure);
    if (result.received) messages.push(`${result.received} ${result.received === 1 ? 'report' : 'reports'} received.`);
    if (records.some(record => record.state === 'blocked')) {
      messages.push('Some reports need attention. Open Edit on the affected report to check its details.');
    }
    if (records.some(record => record.state === 'queued')) {
      messages.push('Some reports are still waiting or syncing. Check again in a moment.');
    }
    if (result.failure) messages.push(status.textContent);
    if (!messages.length) messages.push('No reports waiting to sync. Open a draft and use Save to Sync to queue it.');
    savedStatus.textContent = messages.join(' ');
  } catch {
    savedStatus.textContent = 'Could not check saved reports. Your unsynced reports are still on this device.';
  } finally {
    syncButton.disabled = false;
    syncButton.textContent = 'Sync now';
  }
}

// Resize photos on the phone and strip original metadata by re-encoding to JPEG.
async function compress(file) {
  if (file.size > 20 * 1024 * 1024) throw new Error('Choose an image smaller than 20 MB.');
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1280 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.8, 0.6, 0.4]) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= 512 * 1024) return blob;
    }
    throw new Error('The photo could not be reduced enough. Try a smaller photo.');
  } finally {
    image.close();
  }
}

// Use the calendar date in the worker's device timezone, including near midnight.
function localDate() {
  const now = new Date();
  const parts = [now.getFullYear(), now.getMonth() + 1, now.getDate()];
  return parts.map(part => String(part).padStart(2, '0')).join('-');
}

// Restore the selected local draft or start a new report using the cached site catalog.
async function initializeForm() {
  const editId = params.get('edit');
  if (editId && offlineReady()) {
    // Keep the original revision ID even if another device edits the report during download.
    try {
      const response = await fetch('/fieldapp/api/edit/' + encodeURIComponent(editId), { cache: 'no-store' });
      if (!response.ok) throw new Error('Download requires an active connection and field access.');
      const { payload, name } = await response.json();
      const attachments = [];
      for (const [index, id] of payload.photos.entries()) {
        const photo = await fetch('/fieldapp/api/edit/' + editId + '/photos/' + payload.revision + '/' + id, { cache: 'no-store' });
        if (!photo.ok) throw new Error('Could not download the complete report. Try again on Wi-Fi.');
        attachments.push({ id, label: 'Saved photo ' + (index + 1), bytes: await photo.arrayBuffer() });
      }
      const revision = crypto.randomUUID();
      const draft = { id: revision, owner: profile.owner, workName: name, state: 'draft', attachments,
        payload: { ...payload, base: payload.revision, revision } };
      await putRecord(draft);
      history.replaceState(null, '', '/fieldapp/?draft=' + revision);
      params.delete('edit');
      params.set('draft', revision);
    } catch (error) {
      status.textContent = error.message;
      return;
    }
  }
  const draftId = params.get('draft');
  if (!offlineReady()) return;
  let existing = draftId ? await getRecord(draftId) : null;
  if (draftId && (!existing || existing.owner !== profile.owner ||
      !['draft', 'queued', 'blocked'].includes(existing.state))) {
    status.textContent = 'This record is no longer editable from the offline queue.';
    return;
  }
  if (existing && ['queued', 'blocked'].includes(existing.state)) {
    // Pause upload before editing. An already attempted payload gets a fresh revision ID.
    existing = await updateRecord(draftId, item => {
      if (item?.owner !== profile.owner || !['queued', 'blocked'].includes(item.state) || item.lease > Date.now()) return;
      const payload = { ...item.payload };
      if (item.attempted) {
        payload.supersedes = [...(payload.supersedes || []), payload.revision];
        payload.revision = crypto.randomUUID();
      }
      return { ...item, state: 'draft', attempted: false, lease: 0, payload };
    });
    if (!existing) {
      status.textContent = 'This record is syncing or has already been received. Check Saved records.';
      return;
    }
  }

  // A second tab opening a draft takes over its writes. An older tab cannot put it
  // back into the queue or overwrite it once another screen has opened it.
  const draftToken = crypto.randomUUID();
  if (existing) {
    existing = await updateRecord(draftId, item =>
      item?.state === 'draft' && item.owner === profile.owner
        ? { ...item, draftToken } : undefined);
    if (!existing) {
      status.textContent = 'This draft is no longer available. Check Saved records.';
      return;
    }
  }

  const owner = profile.owner;
  const controls = form.elements;
  const message = $('#save-status');
  const id = existing?.id || crypto.randomUUID();
  const record = existing?.payload || {
    id, revision: crypto.randomUUID(), base: null, workId: params.get('work') || '',
    date: localDate(), lat: null, lon: null, consents: [],
  };
  // Older drafts can still be recovered after switching to the new form.
  if (!record.date) record.date = localDate();
  record.storyContentId ||= crypto.randomUUID();
  let attachments = existing?.attachments || [];
  let writes = Promise.resolve();
  let addingPhoto = false;
  let submitting = false;
  let queued = false;
  // Switching records waits for disk writes. Opening the drawer itself stays instant.
  flushDraft = async () => {
    if (addingPhoto || submitting) throw new Error('The current draft is still saving.');
    await writes;
  };
  const workOptions = new Map((profile.works || []).map(work => [String(work.id), work]));
  for (const site of await getLocalSites(owner)) {
    if (!workOptions.has(site.serverId) || site.id === record.workId) workOptions.set(site.id, site);
  }
  const workLocked = Boolean(record.base || record.supersedes?.length);
  const configured = Array.isArray(profile.types);
  const updateMapLocation = configured ? attachSitePicker({
    profile, record, controls, works: workOptions, locked: workLocked,
    onReportLocationChange: () => {
      delete record.locationFromSite;
      if (params.has('draft')) saveDraft();
    },
    onNewSite: async site => {
      if (profile?.owner !== owner) throw new Error('Account changed');
      if (site.creation) {
        await putLocalSite({ ...site, owner });
        return;
      }
      profile = { ...profile, works: [...profile.works.filter(work => work.id !== site.id), site] };
      await putProfile(profile);
    },
    onReportLocationChange: saveDraft,
  }) : () => {};
  if (!configured) {
    for (const [kind, label] of [['project', 'Projects'], ['business', 'Businesses']]) {
      const group = document.createElement('optgroup');
      group.label = label;
      for (const [id, work] of workOptions) {
        if (work.kind === kind && (!workLocked || id === record.workId)) group.append(new Option(work.name, id));
      }
      if (group.children.length) controls.workId.append(group);
    }
    controls.workId.value = workOptions.has(record.workId) ? record.workId : '';
  }
  if (!workOptions.size) status.textContent = 'No projects or businesses are available.';
  $('#worker').textContent = profile.name;
  // Keep existing offline drafts and sync payloads readable while naming the form
  // controls after the team's database columns.
  const metricInputs = {
    people: controls.people_served,
    employees: controls.employee_count, hours: controls.hours_contributed, revenue: controls.monthly_revenue,
  };
  const textInputs = { note: controls.field_note, story: controls.story_text };
  for (const [key, input] of Object.entries({ ...textInputs, ...metricInputs })) input.value = record[key] ?? '';
  const consentPanels = new Map();
  if (record.lat !== null) $('#gps-status').textContent = 'Location recorded.';

  // Return the photo IDs and story key that consent can refer to.
  function contentChoices() {
    const options = attachments.map(photo => [photo.id, photo.label]);
    if (textInputs.story.value.trim()) options.unshift(['story', 'Story']);
    return options;
  }
  let shownType;
  const configuredInputs = $('#configured-metrics');
  const valuesByType = new Map();
  const draftType = record.projectType || workOptions.get(record.workId)?.project_type_id;
  const legacyKeys = new Map([
    ['People Served', 'people'], ['Hours Contributed', 'hours'],
    ['Employee Count', 'employees'], ['Monthly Revenue', 'revenue'],
  ]);
  const metricDefinitionsForType = typeId => {
    const type = profile.types.find(item => item.id === typeId);
    const supported = {
      Education: ['People Served', 'Hours Contributed'],
      'Basic Human Needs': ['People Served', 'Hours Contributed'],
      'Job Creation': ['Employee Count', 'Monthly Revenue'],
    }[type?.pillar] || ['People Served', 'Hours Contributed', 'Employee Count', 'Monthly Revenue'];
    const supportedNames = new Set(supported.map(name => name.toLowerCase()));
    return (type?.metrics || []).filter(metric => !metric.legacyOnly && supportedNames.has(String(metric.name).toLowerCase()));
  };
  // Switch metric inputs to the selected site type while remembering values already entered.
  function showContent() {
    const selected = workOptions.get(controls.workId.value);
    const canUseBusinessMetrics = selected?.kind === 'business';
    const metrics = !configured && selected
      ? (canUseBusinessMetrics ? ['employees', 'hours', 'revenue'] : ['people', 'hours']) : [];
    if (configured && shownType !== selected?.project_type_id) {
      if (shownType) {
        valuesByType.set(shownType, Object.fromEntries(
          [...configuredInputs.querySelectorAll('input')].map(input => [input.dataset.metricId, input.value])
        ));
      }
      shownType = selected?.project_type_id;
      configuredInputs.replaceChildren();
      const allDefinitions = profile.types.find(item => item.id === shownType)?.metrics || [];
      const definitions = metricDefinitionsForType(shownType);
      for (const metric of definitions) {
        const input = document.createElement('input');
        input.type = 'number';
        input.min = '0';
        input.max = '10000000000';
        input.step = metric.type === 'integer' ? '1' : 'any';
        input.dataset.metricId = metric.id;
        const originalValue = shownType === draftType
          ? record.metrics?.[metric.id] ?? record[legacyKeys.get(metric.name)] ?? (metric.name === 'People Served'
            ? record.schoolRegistrations ?? record.metrics?.[allDefinitions.find(item => /school registrations/i.test(item.name))?.id]
            : undefined)
          : undefined;
        input.value = valuesByType.get(shownType)?.[metric.id] ?? originalValue ?? '';
        const label = document.createElement('label');
        const title = document.createElement('span');
        title.textContent = metric.name;
        label.append(title);
        if (metric.description) {
          const hint = document.createElement('small');
          hint.className = 'metric-description';
          hint.textContent = metric.description;
          label.append(hint);
        }
        label.append(input);
        const row = document.createElement('p');
        row.append(label);
        configuredInputs.append(row);
      }
    }
    const configuredDefinitions = configured ? metricDefinitionsForType(selected?.project_type_id) : [];
    const hasConfiguredMetrics = configuredDefinitions.length > 0 && Boolean(selected);
    configuredInputs.hidden = !hasConfiguredMetrics;
    for (const input of configuredInputs.querySelectorAll('input')) input.disabled = !hasConfiguredMetrics;
    $('#metrics').hidden = metrics.length === 0 && !hasConfiguredMetrics;
    $('#story-field').hidden = false;
    textInputs.story.disabled = false;
    textInputs.story.required = false;
    for (const row of form.querySelectorAll('[data-metric]')) {
      const key = row.dataset.metric;
      row.hidden = !metrics.includes(key);
      const input = metricInputs[key];
      input.disabled = row.hidden;
      input.required = false;
    }
  }
  // Keep the consent checkbox and guardian controls scoped to one item.
  function updateConsentPanel(panel) {
    const exempt = panel.querySelector('[data-consent-exempt]').checked;
    const people = panel.querySelector('[data-consent-people]');
    people.hidden = exempt;
    panel.querySelector('[data-add-consent]').disabled = exempt;
    for (const row of people.children) {
      const minor = row.querySelector('[data-key=minor]').checked;
      for (const input of row.querySelectorAll('input')) input.disabled = exempt;
      const guardian = row.querySelector('[data-guardian-fields]');
      guardian.hidden = !minor;
      for (const input of guardian.querySelectorAll('input')) {
        input.disabled = exempt || !minor;
        input.required = minor;
      }
      const subjectGrant = row.querySelector('[data-subject-grant]');
      subjectGrant.hidden = minor;
      subjectGrant.querySelector('input').disabled = exempt || minor;
    }
  }

  // Build one person’s fields and track who gave consent and when.
  function addConsent(panel, data = {}) {
    const row = $('#person').content.firstElementChild.cloneNode(true);
    row.dataset.consentId = data.id || crypto.randomUUID();
    const [legacyFirst = '', ...legacyLast] = (data.subject || '').trim().split(/\s+/);
    const [giverFirst = '', ...giverLast] = (data.grantedBy || '').trim().split(/\s+/);
    data = {
      subject_first: legacyFirst, subject_last: legacyLast.join(' '),
      guardian_first: data.minor ? giverFirst : '',
      guardian_last: data.minor ? giverLast.join(' ') : '',
      ...data,
    };
    panel.querySelector('[data-consent-people]').append(row);
    for (const input of row.querySelectorAll('[data-key]')) {
      if (input.type === 'checkbox') input.checked = Boolean(data[input.dataset.key]);
      else input.value = data[input.dataset.key] || '';
    }
    if (data.grantedAt) row.dataset.grantedAt = data.grantedAt;
    if (data.withdrawnAt) row.dataset.withdrawnAt = data.withdrawnAt;
    updateConsentPanel(panel);
    for (const key of ['granted', 'guardian']) {
      row.querySelector(`[data-key=${key}]`).addEventListener('input', event => {
        row.dataset.grantedAt = event.target.checked ? new Date().toISOString() : '';
      });
    }
    row.querySelector('[data-key=minor]').addEventListener('input', () => {
      row.querySelector('[data-key=granted]').checked = false;
      row.querySelector('[data-key=guardian]').checked = false;
      row.dataset.grantedAt = '';
      updateConsentPanel(panel);
    });
    row.querySelector('button').onclick = () => { row.remove(); saveDraft(); };
  }
  // Associate each consent card with its own photo ID or the story key, including older saved consent.
  function addConsentPanel(id, container, restore = false) {
    const panel = $('#item-consent').content.firstElementChild.cloneNode(true);
    const title = id === 'story' ? 'Story' : 'Photo ' + (attachments.findIndex(photo => photo.id === id) + 1);
    panel.querySelector('.field-consent-heading').textContent = title + ' consent';
    consentPanels.set(id, panel);
    container.append(panel);
    const checkbox = panel.querySelector('[data-consent-exempt]');
    checkbox.checked = restore && (record.noPeople || record.consentExemptContent?.includes(id));
    checkbox.addEventListener('input', () => {
      if (!checkbox.checked && !panel.querySelector('[data-consent-people]').children.length) addConsent(panel);
      updateConsentPanel(panel);
    });
    panel.querySelector('[data-add-consent]').onclick = () => {
      addConsent(panel);
      panel.querySelector('[data-consent-people]').lastElementChild.querySelector('input').focus();
    };
    const saved = restore ? (record.consents || []).filter(consent => consent.content === id) : [];
    for (const consent of saved) addConsent(panel, consent);
    if (!saved.length && !checkbox.checked) addConsent(panel);
    updateConsentPanel(panel);
  }

  // Show the story’s consent section only while a story is present.
  function updateStoryConsent(restore = false) {
    if (textInputs.story.value.trim()) {
      if (!consentPanels.has('story')) addConsentPanel('story', $('#story-consent'), restore);
    } else {
      consentPanels.get('story')?.remove();
      consentPanels.delete('story');
    }
  }

  // Create a local thumbnail and its matching consent controls without uploading the preview.
  function showPhoto(photo, restore = false) {
    const item = document.createElement('li');
    const heading = document.createElement('div');
    heading.className = 'field-photo-heading';
    const blob = photo.bytes instanceof ArrayBuffer ? new Blob([photo.bytes], { type: 'image/jpeg' }) : photo.blob;
    let previewUrl;
    if (blob instanceof Blob) {
      const preview = document.createElement('img');
      preview.alt = 'user submitted image';
      preview.width = preview.height = 56;
      previewUrl = URL.createObjectURL(blob);
      preview.src = previewUrl;
      preview.onerror = () => { preview.hidden = true; };
      heading.append(preview);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove photo';
    remove.onclick = () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      attachments = attachments.filter(attachment => attachment.id !== photo.id);
      consentPanels.delete(photo.id);
      item.remove();
      attachments.forEach((attachment, index) => {
        consentPanels.get(attachment.id).querySelector('.field-consent-heading').textContent =
          'Photo ' + (index + 1) + ' consent';
      });
      saveDraft();
    };
    heading.append(photo.label, remove);
    item.append(heading);
    $('#photo-list').append(item);
    addConsentPanel(photo.id, item, restore);
  }
  // Convert the current controls into a serializable report payload and keep binary attachments alongside it.
  function snapshot() {
    const data = { ...record, workId: controls.workId.value };
    for (const [key, input] of Object.entries(textInputs)) data[key] = input.disabled ? '' : input.value;
    for (const [key, input] of Object.entries(metricInputs)) data[key] = input.disabled || input.value === '' ? null : Number(input.value);
    delete data.schoolRegistrations;
    if (configured) {
      data.projectType = controls.projectType.value;
      data.metrics = Object.fromEntries([...configuredInputs.querySelectorAll('input')]
        .filter(input => !input.disabled && input.value !== '')
        .map(input => [input.dataset.metricId, Number(input.value)]));
    }
    delete data.entryType;
    data.noPeople = false;
    data.consentVersion = 4;
    data.consentExemptContent = [...consentPanels].filter(([, panel]) =>
      panel.querySelector('[data-consent-exempt]').checked).map(([id]) => id);
    data.consents = [...consentPanels].filter(([id]) => !data.consentExemptContent.includes(id))
      .flatMap(([content, panel]) => Array.from(panel.querySelector('[data-consent-people]').children, row => {
        const consent = Object.fromEntries([...row.querySelectorAll('[data-key]')].filter(input => !input.disabled).map(input =>
          [input.dataset.key, input.type === 'checkbox' ? input.checked : input.value.trim()]));
        const giver = consent.minor
          ? [consent.guardian_first, consent.guardian_last]
          : [consent.subject_first, consent.subject_last];
        return {
          id: row.dataset.consentId, content, ...consent, guardian: Boolean(consent.guardian),
          granted: consent.minor ? Boolean(consent.guardian) : Boolean(consent.granted),
          grantedBy: giver.filter(Boolean).join(' '),
          grantedAt: row.dataset.grantedAt || null,
          withdrawnAt: row.dataset.withdrawnAt || null,
        };
      }));
    return { id, owner, workName: workOptions.get(data.workId)?.name || existing?.workName || 'Untitled record', state: 'draft', attachments: [...attachments], payload: data };
  }
  let hasSavedDraft = Boolean(existing);
  // Commit an editable report only if this tab still owns its draft token.
  async function writeDraft(item) {
    // An older tab must never recreate a draft deleted from another tab.
    const saved = await updateRecord(id, current =>
      (!current && !hasSavedDraft) || (current?.state === 'draft' && current.draftToken === draftToken)
        ? { ...item, draftToken } : undefined);
    if (!saved) throw new Error('Draft was deleted or is open somewhere else.');
    hasSavedDraft = true;
  }
  // Queue a local draft write without blocking the interface.
  function saveDraft() {
    if (submitting || queued) return;
    const draft = snapshot();
    if (!draftId && !params.has('draft')) {
      // Add a local ID only after work begins, so opening a blank form creates no draft.
      history.replaceState(null, '', '/fieldapp/?draft=' + id);
      params.set('draft', id);
    }
    // Serialize writes so an older input event cannot overwrite a newer draft.
    writes = writes.catch(() => {}).then(() => writeDraft(draft));
    writes.then(() => {
      if (!submitting) message.textContent = 'Draft saved on this device.';
    }, () => { message.textContent = 'Could not save the draft. Check storage or whether it is open in another tab.'; });
  }

  showContent();
  updateStoryConsent(true);
  for (const photo of attachments) showPhoto(photo, true);
  form.hidden = false;
  // Map pins and the dropdown both select the same saved project or business.
  controls.workId.addEventListener('input', () => {
    if (record.lat !== null && !record.locationFromSite) return;
    const site = workOptions.get(controls.workId.value);
    if (!Number.isFinite(site?.lat) || !Number.isFinite(site?.lon)) {
      if (record.locationFromSite) {
        record.lat = record.lon = null;
        delete record.locationFromSite;
        updateMapLocation(null);
        $('#gps-status').textContent = 'Tap the map over Solomon Islands to choose the report location.';
      }
      return;
    }
    record.lat = site.lat;
    record.lon = site.lon;
    record.locationFromSite = true;
    updateMapLocation([record.lat, record.lon]);
    $('#gps-status').textContent = 'Report location set from the selected site.';
  });
  form.addEventListener('input', event => {
    if (event.target === textInputs.story) updateStoryConsent();
    if (event.target.type !== 'file') { showContent(); saveDraft(); }
  });
  $('#photos').onchange = async event => {
    addingPhoto = true;
    try {
      if (attachments.length + event.target.files.length > 8) throw new Error('Choose up to eight photos.');
      const photos = [];
      for (const file of event.target.files) {
        const jpeg = await compress(file);
        // Store the JPEG bytes with the report so they survive reopening the app offline.
        photos.push({ id: crypto.randomUUID(), label: file.name, bytes: await jpeg.arrayBuffer() });
      }
      attachments = [...attachments, ...photos];
      for (const photo of photos) showPhoto(photo);
      saveDraft();
    } catch (error) {
      message.textContent = error.message;
    } finally {
      addingPhoto = false;
      event.target.value = '';
    }
  };

  // Capture coordinates once per entry and persist them with the draft.
  // The browser may ask for permission. Reopened drafts keep a prior location fix.
  let locating = false;
  let locationOutsideSolomon = false;
  // Record a GPS fix for the report and preserve an explicit location if one was already selected.
  function captureLocation() {
    if (locating || locationOutsideSolomon || record.lat !== null || queued) return;
    const output = $('#gps-status');
    if (!navigator.geolocation) { output.textContent = 'Location is unavailable in this browser.'; return; }
    locating = true;
    output.textContent = 'Capturing location…';
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      locating = false;
      if (record.lat !== null) return;
      const inSolomonIslands = coords.latitude >= -12.7 && coords.latitude <= -5.0 &&
        coords.longitude >= 154.5 && coords.longitude <= 167.2;
      if (!inSolomonIslands) {
        locationOutsideSolomon = true;
        output.textContent = 'Outside Solomon Islands. The map is centered there; tap the map to set this report location.';
        return;
      }
      record.lat = coords.latitude;
      record.lon = coords.longitude;
      updateMapLocation([record.lat, record.lon]);
      output.textContent = 'Location recorded.';
      if (params.has('draft')) saveDraft();
    }, error => {
      locating = false;
      if (record.lat !== null) return;
      output.textContent = error.code === 1
        ? 'Allow location access in your browser to finish this record. You can keep working in the draft.'
        : 'Location is unavailable. Try moving outdoors. You can keep working in the draft.';
    }, { enableHighAccuracy: true, timeout: 30000 });
  }
  captureLocation();

  // Drafts can be incomplete. Wait for existing autosaves and any selected photos
  // before committing the latest form values and opening a fresh form.
  $('#save-as-draft').addEventListener('click', async () => {
    if (submitting || queued) return;
    if (profile?.owner !== owner) {
      message.textContent = 'Sign in as the original worker to save this draft.';
      return;
    }
    if (addingPhoto) {
      message.textContent = 'Wait while the photos are prepared.';
      return;
    }
    submitting = true;
    try {
      await writes.catch(() => {});
      await writeDraft(snapshot());
      queued = true;
      location.assign('/fieldapp/');
    } catch {
      message.textContent = 'Could not save the draft. Check storage or whether it is open in another tab.';
    } finally {
      submitting = false;
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submitting || queued) return;
    if (!offlineReady() || profile.owner !== owner) {
      message.textContent = 'Reconnect to renew offline access. Your draft is still saved.';
      return;
    }
    if (addingPhoto || record.lat === null) {
      message.textContent = addingPhoto
        ? 'Wait while the photos are prepared.'
        : locationOutsideSolomon
          ? 'Tap the map over Solomon Islands to choose the report location.'
          : 'Waiting for location. Your draft can be reopened until a location is available.';
      if (!addingPhoto && !locationOutsideSolomon) captureLocation();
      return;
    }
    const item = snapshot();
    if (contentChoices().some(([id]) => !item.payload.consentExemptContent.includes(id) &&
        !item.payload.consents.some(consent => consent.content === id)) ||
        item.payload.consents.some(consent => !consent.granted || !consent.grantedAt)) {
      message.textContent = 'Record consent for every photo or story. A guardian must give consent for a child.';
      return;
    }
    submitting = true;
    try {
      await writes.catch(() => {});
      // Save locally even on Wi-Fi. Only the drawer's Sync now button uploads.
      await writeDraft({ ...item, state: 'queued' });
      queued = true;
      location.assign('/fieldapp/#saved');
    } catch {
      message.textContent = queued ? 'Record queued. Open Saved records to sync.' : 'Could not queue the record. Check storage or whether it is open in another tab.';
    } finally {
      submitting = false;
    }
  });
}

// Activate offline support, load the current report, and attach the drawer and connectivity handlers.
async function start() {
  try {
    profile = await getProfile();
  } catch (error) {
    if (!['AbortError', 'InvalidStateError', 'UnknownError'].includes(error.name)) throw error;
    profile = await getProfile();
  }
  const bootstrap = !offlineReady() && navigator.onLine;
  if ('serviceWorker' in navigator) {
    try {
      registration = await navigator.serviceWorker.register('/fieldapp/sw.js', { type: 'module' });
    } catch { /* Staff can still retry setup while online. */ }
  }
  // Cached sites can render immediately. A queued edit claims the record
  // before foreground sync starts, so it stays on this device while being edited.
  if (bootstrap) {
    login.hidden = true;
    status.textContent = 'Loading the field form…';
    await refreshWorkspace();
  } else {
    showReadiness();
  }
  await initializeForm();
  navigator.serviceWorker?.ready.then(() => {
    if (offlineReady() && retryWorkspace.hidden && login.hidden) showReadiness();
  }).catch(() => {});
  menu.addEventListener('click', openSaved);
  $('#saved-close').addEventListener('click', () => panel.close());
  panel.addEventListener('close', () => {
    menu.setAttribute('aria-expanded', 'false');
    if (location.hash === '#saved' || params.get('view') === 'saved') history.replaceState(null, '', '/fieldapp/');
    menu.focus();
  });
  syncButton.onclick = syncNow;
  $('#sign-out').onclick = async () => {
    try {
      if (syncing) await syncing;
      const response = await fetch('/fieldapp/logout', { method: 'POST' });
      if (!response.ok) throw new Error('Sign-out failed');
      // Lock the local view and retain unsynced reports for their original account.
      profile = { ...profile, readyUntil: 0, works: [], recent: [] };
      await putProfile(profile);
      location.replace('/fieldapp/');
    } catch {
      $('#saved-status').textContent = 'Connect to the internet to sign out. Saved records remain on this phone.';
    }
  };
  if (location.hash === '#saved' || params.get('view') === 'saved') await openSaved();
  // Connectivity and page events refresh assignments and sign-in only.
  const refreshIfOnline = () => {
    if (navigator.onLine && !profile?.preview) void refreshWorkspace().catch(() => {});
  };
  if (!bootstrap && offlineReady()) refreshIfOnline();
  window.addEventListener('online', refreshIfOnline);
  window.addEventListener('pageshow', event => { if (event.persisted) refreshIfOnline(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshIfOnline(); });
  if (navigator.storage?.persist && profile) {
    navigator.storage.persist().catch(() => { /* Offline storage still works when persistence is unavailable. */ });
  }
}
retryWorkspace.onclick = () => location.reload();
start().catch(error => {
  console.error('Field app startup failed:', error);
  const storageErrors = ['AbortError', 'InvalidStateError', 'NotFoundError', 'QuotaExceededError',
    'SecurityError', 'UnknownError', 'VersionError'];
  status.textContent = error.name === 'StorageUpgradeBlocked'
    ? 'Close your other Field App tabs, then retry to finish the offline storage update.'
    : storageErrors.includes(error.name)
      ? 'The browser could not access saved reports. Retry in the browser you normally use for field work.'
      : 'The field form could not load. Retry loading the field form.';
  retryWorkspace.hidden = false;
});
