// Adds interactive behavior to employee and inquiry views, including form helpers and inquiry history.

document.addEventListener('DOMContentLoaded', () => {
  const emailInput = document.querySelector('#new-employee-email');
  const usernameInput = document.querySelector('#new-employee-username');
  if (emailInput && usernameInput) {
    const prefillUsername = () => {
      if (usernameInput.dataset.edited === 'true') return;
      usernameInput.value = emailInput.value.split('@')[0] || '';
    };
    if (!usernameInput.value) prefillUsername();
    emailInput.addEventListener('input', prefillUsername);
    usernameInput.addEventListener('input', () => { usernameInput.dataset.edited = 'true'; });
  }
  document.querySelectorAll('.employee-history-toggle[data-history-url]').forEach(button => {
    let loaded = false;
    button.addEventListener('click', async () => {
      const historyRow = document.getElementById(button.getAttribute('aria-controls'));
      if (!historyRow) return;
      const opening = historyRow.hidden;
      historyRow.hidden = !opening;
      button.setAttribute('aria-expanded', String(opening));
      button.querySelector('.employee-history-toggle__hint').textContent = opening ? 'Hide history' : 'View history';
      if (!opening || loaded) return;
      loaded = true;
      const body = historyRow.querySelector('.employee-history__body');
      body.textContent = 'Loading history…';
      try {
        const response = await fetch(button.dataset.historyUrl, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'History could not be loaded.');
        if (!payload.length) { body.textContent = 'No employee creation or role changes recorded.'; return; }
        const list = document.createElement('ul');
        payload.forEach(item => {
          const row = document.createElement('li');
          const actor = [item.actor_first_name, item.actor_last_name].filter(Boolean).join(' ') || 'Former administrator';
          const date = item.created_at ? new Date(item.created_at).toLocaleString() : 'Time unavailable';
          row.textContent = item.event_type === 'role_changed'
            ? `${actor} changed role from ${item.old_role || '—'} to ${item.new_role || '—'} · ${date}`
            : item.event_type === 'employee_created'
              ? `${actor} created this employee with the ${item.new_role || 'Viewer'} role · ${date}`
              : item.event_type === 'field_access_granted'
                ? `${actor} granted Field access · ${date}`
                : item.event_type === 'field_access_removed'
                  ? `${actor} removed Field access · ${date}`
                  : item.event_type === 'employee_deleted'
                    ? `${actor} deleted this employee and disabled site access · ${date}`
                    : `${actor} approved account access · ${date}`;
          list.append(row);
        });
        body.replaceChildren(list);
      } catch (error) {
        body.textContent = error.message;
        loaded = false;
      }
    });
  });

  document.querySelectorAll('.inquiry-toggle').forEach(button => {
    button.addEventListener('click', async () => {
      const row = document.getElementById(button.getAttribute('aria-controls'));
      const opening = row.hidden;
      row.hidden = !opening;
      button.setAttribute('aria-expanded', String(opening));
      button.querySelector('.inquiry-toggle-hint').textContent = opening ? 'Hide details' : 'View details';
      if (!opening) return;
      const list = row.querySelector('.inquiry-activity-list');
      if (!list || list.dataset.loaded === 'true' || list.dataset.loading === 'true') return;
      list.dataset.loading = 'true';
      list.replaceChildren(Object.assign(document.createElement('li'), { textContent: 'Loading activity…' }));
      try {
        const response = await fetch(list.dataset.activityUrl, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Activity history could not be loaded.');
        list.replaceChildren();
        if (!payload.length) list.append(Object.assign(document.createElement('li'), { textContent: 'No activity recorded yet.' }));
        payload.forEach(item => {
          const entry = document.createElement('li');
          const actor = [item.emp_first_name, item.emp_last_name].filter(Boolean).join(' ') || item.emp_username || 'Former employee';
          const heading = document.createElement('strong'); heading.textContent = `${actor} · ${item.activity_name || 'Activity'}`;
          entry.append(heading, document.createTextNode(' · '));
          const time = document.createElement('time'); time.dateTime = item.occurred_at || '';
          time.textContent = item.occurred_at ? new Date(item.occurred_at).toLocaleString() : 'Time unavailable'; entry.append(time);
          if (item.activity_note) { const note = document.createElement('span'); note.className = 'inquiry-activity-note'; note.textContent = item.activity_note; entry.append(note); }
          list.append(entry);
        });
        list.dataset.loaded = 'true';
      } catch (error) { list.replaceChildren(Object.assign(document.createElement('li'), { textContent: error.message })); }
      finally { delete list.dataset.loading; }
    });
  });
  document.querySelectorAll('.inquiry-status-form').forEach(form => {
    const select = form.querySelector('select[name="status"]'); const button = form.querySelector('button[type="submit"]'); const original = select.value;
    const updateButton = () => { button.disabled = select.value === original; };
    select.addEventListener('change', updateButton); updateButton();
  });
  const inquiryDialog = document.querySelector('#inquiry-confirm-dialog');
  const inquiryAcceptForm = document.querySelector('#inquiry-accept-form');
  const inquiryConfirmCopy = document.querySelector('#inquiry-confirm-copy');
  document.querySelectorAll('.inquiry-status-form').forEach(form => form.addEventListener('submit', event => {
    const select = form.querySelector('select[name="status"]');
    if (select.value !== 'Partner/Donor') return;
    event.preventDefault();
    const target = form.dataset.conversionTarget;
    if (!target || !inquiryDialog || !inquiryAcceptForm) return;
    inquiryAcceptForm.action = form.dataset.acceptUrl;
    inquiryConfirmCopy.textContent = `Confirm adding this contact to the ${target} table? Partner entries will remain unpublished until an Admin publishes them.`;
    if (typeof inquiryDialog.showModal === 'function') inquiryDialog.showModal();
    else if (window.confirm(inquiryConfirmCopy.textContent)) inquiryAcceptForm.submit();
  }));
  inquiryDialog?.querySelector('.inquiry-confirm-cancel')?.addEventListener('click', () => inquiryDialog.close());
});
