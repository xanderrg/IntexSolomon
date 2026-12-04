// Filters the photo picker by S3 folder and writes the selected library ID into the page editor form.


document.addEventListener('DOMContentLoaded', () => {
    const dialog = document.getElementById('cms-photo-dialog');
    const closeButton = document.getElementById(
        'cms-close-photo-dialog'
    );
    const folderFilter = document.getElementById('cms-photo-folder-filter');
    const photoOptions = [...document.querySelectorAll('.cms-photo-option')];
    const resultCount = document.getElementById('cms-photo-result-count');
    const emptyFolderMessage = document.getElementById('cms-photo-empty-folder');

    if (!dialog || !closeButton) return;

    let activeInput = null;
    let activePreview = null;

    // Use the selected folder to control visible items, including photos in its subfolders.
    function filterPhotos() {
        const selectedFolder = folderFilter?.value || '';
        let visibleCount = 0;
        photoOptions.forEach(option => {
            const folder = option.dataset.photoFolder || '';
            const isVisible = !selectedFolder ||
                (selectedFolder === '__root__'
                    ? folder === ''
                    : folder === selectedFolder || folder.startsWith(`${selectedFolder}/`));
            option.hidden = !isVisible;
            if (isVisible) visibleCount += 1;
        });
        if (resultCount) {
            resultCount.textContent = `${visibleCount} photo${visibleCount === 1 ? '' : 's'}`;
        }
        if (emptyFolderMessage) emptyFolderMessage.hidden = visibleCount > 0;
    }

    folderFilter?.addEventListener('change', filterPhotos);
    filterPhotos();

    // Remember the editor input that should receive the selected photo ID.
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
            const photoAlt = button.dataset.photoAlt || 'user submitted image';

            activeInput.value = photoId;

            if (activePreview && photoUrl) {
                activePreview.src = photoUrl;
                activePreview.alt = photoAlt;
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
                    value: photoUrl,
                    altText: photoAlt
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
