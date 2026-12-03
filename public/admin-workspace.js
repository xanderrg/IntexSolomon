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
  document.querySelectorAll('.admin-user-history[data-history-url]').forEach(details => {
    let loaded = false;
    details.addEventListener('toggle', async () => {
      if (!details.open || loaded) return;
      loaded = true;
      const body = details.querySelector('.admin-user-history__body');
      try {
        const response = await fetch(details.dataset.historyUrl, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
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
});
