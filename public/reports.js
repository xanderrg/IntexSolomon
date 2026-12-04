// Opens published report previews and manages the embedded document when the dialog closes.

(() => {
    const dialog = document.querySelector('#report-dialog');
    const frame = dialog?.querySelector('[data-report-frame]');
    const dialogTitle = dialog?.querySelector('#report-dialog-title');
    const newTabLink = dialog?.querySelector('[data-report-new-tab]');

    if (!dialog || !frame || !dialogTitle || !newTabLink) return;

    document.querySelectorAll('.report-open-link[data-report-src]').forEach((link) => {
        link.addEventListener('click', (event) => {
            if (typeof dialog.showModal !== 'function') return;
            event.preventDefault();

            const fileUrl = link.dataset.reportSrc;
            const reportTitle = link.dataset.reportTitle || 'Report';
            frame.src = fileUrl;
            frame.title = `PDF viewer: ${reportTitle}`;
            dialogTitle.textContent = reportTitle;
            newTabLink.href = fileUrl;
            dialog.showModal();
        });
    });

    dialog.querySelector('[data-report-close]')?.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
        frame.removeAttribute('src');
        newTabLink.href = '#';
    });
})();
