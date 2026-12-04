// Moves through published university opportunities and updates navigation controls.

(() => {
    const track = document.getElementById('university_opportunity_track');
    if (!track) return;

    const slides = Array.from(track.querySelectorAll('.university-opportunity-slide'));
    const controls = document.querySelector('.university-opportunity-controls');
    const previousButton = document.querySelector('[data-opportunity-previous]');
    const nextButton = document.querySelector('[data-opportunity-next]');
    const status = document.getElementById('university_opportunity_status');

    track.addEventListener('click', event => {
        const button = event.target instanceof Element
            ? event.target.closest('[data-expand-opportunity]')
            : null;
        if (!button) return;

        const card = button.closest('.university-opportunity-card');
        const details = document.getElementById(button.getAttribute('aria-controls'));
        if (!card || !details) return;
        const summary = card.querySelector('.university-opportunity-card__summary');

        const expanded = button.getAttribute('aria-expanded') !== 'true';
        button.setAttribute('aria-expanded', String(expanded));
        button.textContent = expanded ? 'Less details' : 'More details';
        details.hidden = !expanded;
        if (summary) summary.hidden = expanded;
        card.classList.toggle('is-expanded', expanded);
    });

    if (slides.length < 2 || !controls || !previousButton || !nextButton) return;

    let currentIndex = 0;
    let scrollTimer;

    // Update carousel controls for the number of available opportunities and current layout.
    function syncCarouselVisibility() {
        const canScroll = track.scrollWidth > track.clientWidth + 2;
        controls.hidden = !canScroll;
        if (canScroll) {
            track.setAttribute('tabindex', '0');
        } else {
            track.removeAttribute('tabindex');
            track.scrollLeft = 0;
            currentIndex = 0;
            previousButton.setAttribute('aria-disabled', 'true');
            nextButton.setAttribute('aria-disabled', 'true');
            if (status) status.textContent = '';
        }
        return canScroll;
    }

    // Select the slide nearest the current horizontal scroll position.
    function indexAtCurrentPosition() {
        return slides.reduce((nearest, slide, index) => {
            const slideOffset = slide.offsetLeft - slides[0].offsetLeft;
            const nearestOffset = slides[nearest].offsetLeft - slides[0].offsetLeft;
            return Math.abs(slideOffset - track.scrollLeft) < Math.abs(nearestOffset - track.scrollLeft)
                ? index
                : nearest;
        }, 0);
    }

    // Refresh the active opportunity and navigation controls after scrolling.
    function updateCarouselState(announce = false) {
        const nextIndex = indexAtCurrentPosition();
        const changed = nextIndex !== currentIndex;
        currentIndex = nextIndex;

        previousButton.setAttribute('aria-disabled', String(currentIndex === 0));
        nextButton.setAttribute('aria-disabled', String(currentIndex === slides.length - 1));

        if (status && (changed || announce)) {
            const title = slides[currentIndex].querySelector('h4')?.textContent.trim();
            status.textContent = `Opportunity ${currentIndex + 1} of ${slides.length}${title ? `: ${title}` : ''}`;
        }
    }

    // Scroll the requested opportunity into view.
    function showOpportunity(index) {
        if (index < 0 || index >= slides.length) return;
        const slideOffset = slides[index].offsetLeft - slides[0].offsetLeft;
        track.scrollTo({ left: slideOffset, behavior: 'smooth' });
        updateCarouselState(true);
    }

    previousButton.addEventListener('click', () => showOpportunity(currentIndex - 1));
    nextButton.addEventListener('click', () => showOpportunity(currentIndex + 1));
    track.addEventListener('scroll', () => {
        window.clearTimeout(scrollTimer);
        scrollTimer = window.setTimeout(() => updateCarouselState(), 100);
    }, { passive: true });
    window.addEventListener('resize', () => {
        if (syncCarouselVisibility()) updateCarouselState();
    });

    if (syncCarouselVisibility()) updateCarouselState(true);
})();
