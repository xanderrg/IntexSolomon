// Opens the relevant involvement details when a visitor selects a Get Involved card.

(() => {
    document.querySelectorAll('[data-involvement-toggle]').forEach((button) => {
        const dialogId = button.getAttribute('aria-controls');
        const dialog = dialogId ? document.getElementById(dialogId) : null;
        if (!(dialog instanceof HTMLDialogElement)) return;

        let opener = button;
        const dialogImage = dialog.querySelector('.involvement-dialog__image-wrap img');

        button.addEventListener('click', () => {
            opener = button;
            const cardImage = button.closest('.involvement-card')?.querySelector('.involvement-card__image');
            if (cardImage && dialogImage) {
                dialogImage.src = cardImage.currentSrc || cardImage.src;
                dialogImage.alt = cardImage.alt;
            }
            button.setAttribute('aria-expanded', 'true');
            dialog.showModal();
        });

        dialog.querySelector('[data-involvement-dialog-close]')?.addEventListener('click', () => {
            dialog.close();
        });

        dialog.addEventListener('click', (event) => {
            if (event.target === dialog) dialog.close();
        });

        dialog.addEventListener('close', () => {
            opener.setAttribute('aria-expanded', 'false');
            opener.focus();
        });
    });
})();
