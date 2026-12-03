(() => {
    document.querySelectorAll('[data-involvement-toggle]').forEach((button) => {
        const detailsId = button.getAttribute('aria-controls');
        const details = detailsId ? document.getElementById(detailsId) : null;
        const card = button.closest('.involvement-card');
        const label = button.querySelector('[data-involvement-toggle-label]');
        const icon = button.querySelector('[data-involvement-toggle-icon]');

        if (!details || !card || !label) return;

        button.addEventListener('click', () => {
            const isExpanded = button.getAttribute('aria-expanded') === 'true';
            const willExpand = !isExpanded;

            button.setAttribute('aria-expanded', String(willExpand));
            details.hidden = !willExpand;
            card.classList.toggle('is-expanded', willExpand);
            label.textContent = willExpand
                ? button.dataset.openLabel
                : button.dataset.closedLabel;
            if (icon) icon.textContent = willExpand ? '−' : '＋';
        });
    });
})();
