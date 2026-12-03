
document.addEventListener('DOMContentLoaded', () => {
    const dialog = document.getElementById('cms-photo-dialog');
    const closeButton = document.getElementById(
        'cms-close-photo-dialog'
    );

    if (!dialog || !closeButton) return;

    let activeInput = null;
    let activePreview = null;

    // Open the gallery for the selected image field.
    document.querySelectorAll('.cms-choose-photo').forEach(button => {
        button.addEventListener('click', () => {
            activeInput = document.getElementById(
                button.dataset.photoInput
            );

            activePreview = document.getElementById(
                button.dataset.previewId
            );

            dialog.showModal();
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
