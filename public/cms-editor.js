// Coordinates the page editor form and live preview iframe so staff can edit drafts while seeing the public layout.

document.addEventListener('DOMContentLoaded', () => {
    const frame = document.getElementById('cms-live-preview');
    const form = document.getElementById('cms-edit-form');
    if (!frame || !form) return;

    const send = message => {
        if (frame.contentWindow) frame.contentWindow.postMessage(message, window.location.origin);
    };

    const valueFor = fieldKey => [...form.querySelectorAll('[data-cms-value]')]
        .find(input => input.dataset.fieldKey === fieldKey);

    // Receive edits from the preview frame and update the matching form controls.
    window.addEventListener('message', event => {
        if (event.origin !== window.location.origin || event.source !== frame.contentWindow) return;
        const message = event.data;
        if (!message || typeof message.fieldKey !== 'string') return;

        if (message.type === 'cms-field-value' && typeof message.value === 'string') {
            const input = valueFor(message.fieldKey);
            if (input) input.value = message.value;
        } else if (message.type === 'cms-edit-image') {
            document.dispatchEvent(new CustomEvent('cms-open-photo-picker', {
                detail: { fieldKey: message.fieldKey }
            }));
        }
    });

    // Initialize the preview again after its document loads.
    frame.addEventListener('load', () => {
        form.querySelectorAll('[data-cms-value]').forEach(input => {
            send({ type: 'cms-field-value', fieldKey: input.dataset.fieldKey, value: input.value });
        });
    });

    // Collect current editor values before the form posts the draft.
    form.addEventListener('submit', () => {
        const previewDocument = frame.contentDocument;
        if (!previewDocument) return;
        previewDocument.querySelectorAll('[data-cms-field], [data-dynamic-field]').forEach(target => {
            // The iframe's DOM uses a different JS realm, so instanceof against
            // the parent window's HTMLImageElement is unreliable here.
            if (target.tagName === 'IMG' || target.hasAttribute('data-cms-image-field')) return;
            const fieldKey = target.dataset.cmsField || target.dataset.dynamicField;
            const input = valueFor(fieldKey);
            if (input) input.value = target.innerText;
        });
    });
});
