
document.addEventListener('DOMContentLoaded', () => {
    const dialog = document.getElementById('cms-photo-dialog');
    const closeButton = document.getElementById(
        'cms-close-photo-dialog'
    );

    if (!dialog || !closeButton) return;

    let activeInput = null;
    let activePreview = null;

    function openPicker(fieldKey, preview = null) {
        activeInput = [...document.querySelectorAll('input[name^="photos["]')]
            .find(input => input.dataset.fieldKey === fieldKey) || null;
        activePreview = preview;
        if (activeInput) dialog.showModal();
    }

    document.addEventListener('cms-open-photo-picker', event => {
        openPicker(event.detail?.fieldKey);
    });

    // Retain the field editor's button behavior on pages without an inline preview.
    document.querySelectorAll('.cms-choose-photo').forEach(button => {
        button.addEventListener('click', () => {
            const input = document.getElementById(button.dataset.photoInput);
            openPicker(input?.dataset.fieldKey, document.getElementById(button.dataset.previewId));
        });
    });

    // Select an S3 photo.
    document.querySelectorAll('.cms-photo-option').forEach(button => {
        button.addEventListener('click', () => {
            if (!activeInput) return;

            const photoId = button.dataset.photoId;
            const photoUrl = button.dataset.photoUrl;

            activeInput.value = photoId;

            if (activePreview && photoUrl) {
                activePreview.src = photoUrl;
                activePreview.hidden = false;
            } else if (activePreview) {
                // Keep the selected library ID even when this browser cannot
                // preview the original format (for example, HEIC).
                activePreview.removeAttribute('src');
                activePreview.hidden = true;
            }

            const previewFrame = document.getElementById('cms-live-preview');
            const fieldKey = activeInput.dataset.fieldKey;
            if (previewFrame?.contentWindow && fieldKey && photoUrl) {
                previewFrame.contentWindow.postMessage({
                    type: 'cms-image-value',
                    fieldKey,
                    value: photoUrl
                }, window.location.origin);
            }

            dialog.close();
        });
    });

    // Close without selecting.
    closeButton.addEventListener('click', () => {
        dialog.close();
    });
});
