// Connects the admin record delete dialog to the selected record and its form action.

(() => {
    const dialog = document.getElementById('admin-delete-dialog');
    const form = document.getElementById('admin-delete-form');
    const name = document.getElementById('admin-delete-name');
    if (!dialog || !form || !name || typeof dialog.showModal !== 'function') return;

    let returnFocusTo = null;
    document.querySelectorAll('[data-delete-url]').forEach((button) => {
        button.addEventListener('click', () => {
            returnFocusTo = button;
            form.action = button.dataset.deleteUrl;
            name.textContent = button.dataset.deleteLabel || 'this record';
            dialog.showModal();
            dialog.querySelector('[data-close-delete-dialog]')?.focus();
        });
    });

    dialog.querySelector('[data-close-delete-dialog]')?.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => returnFocusTo?.focus());
})();
