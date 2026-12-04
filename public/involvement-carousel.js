// Controls movement through the Get Involved cards and reflects what is currently visible.

(() => {
    const track = document.getElementById('involvement_options');
    if (!track) return;

    const slides = Array.from(track.querySelectorAll('.involvement-carousel__slide'));
    const previousButton = document.querySelector('[data-involvement-previous]');
    const nextButton = document.querySelector('[data-involvement-next]');
    const status = document.getElementById('involvement_carousel_status');
    const carouselViewport = window.matchMedia('(max-width: 1050px)');

    if (slides.length < 2 || !previousButton || !nextButton) return;

    let currentIndex = 0;
    let scrollTimer;
    let isCarousel = carouselViewport.matches;

    // Disable navigation at the first and last slides.
    function updateControls() {
        previousButton.setAttribute('aria-disabled', String(currentIndex === 0));
        nextButton.setAttribute('aria-disabled', String(currentIndex === slides.length - 1));
    }

    // Expose the current slide position to visitors.
    function updateStatus() {
        if (!status) return;
        const title = slides[currentIndex].querySelector('h3')?.textContent.trim();
        status.textContent = `Option ${currentIndex + 1} of ${slides.length}${title ? `: ${title}` : ''}`;
    }

    // Calculate the scroll coordinate for a slide inside the track.
    function slideOffset(index) {
        return slides[index].offsetLeft - slides[0].offsetLeft;
    }

    // Find the closest slide after touch or trackpad scrolling.
    function nearestSlideIndex() {
        return slides.reduce((nearest, slide, index) => {
            const distance = Math.abs(slideOffset(index) - track.scrollLeft);
            const nearestDistance = Math.abs(slideOffset(nearest) - track.scrollLeft);
            return distance < nearestDistance ? index : nearest;
        }, 0);
    }

    // Clamp the requested index and scroll the track to that card.
    function goTo(index) {
        if (!isCarousel || index < 0 || index >= slides.length) return;
        currentIndex = index;
        updateControls();
        updateStatus();
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        track.scrollTo({ left: slideOffset(index), behavior: reduceMotion ? 'auto' : 'smooth' });
    }

    // Refresh carousel controls when the viewport changes the layout.
    function syncResponsiveMode() {
        isCarousel = carouselViewport.matches;
        if (isCarousel) {
            track.setAttribute('tabindex', '0');
            track.scrollTo({ left: slideOffset(currentIndex), behavior: 'auto' });
        } else {
            currentIndex = 0;
            track.removeAttribute('tabindex');
            track.scrollLeft = 0;
        }
        updateControls();
        updateStatus();
    }

    previousButton.addEventListener('click', () => goTo(currentIndex - 1));
    nextButton.addEventListener('click', () => goTo(currentIndex + 1));
    track.addEventListener('scroll', () => {
        if (!isCarousel) return;
        window.clearTimeout(scrollTimer);
        scrollTimer = window.setTimeout(() => {
            const nextIndex = nearestSlideIndex();
            if (nextIndex === currentIndex) return;
            currentIndex = nextIndex;
            updateControls();
            updateStatus();
        }, 100);
    }, { passive: true });
    window.addEventListener('resize', syncResponsiveMode);

    syncResponsiveMode();
})();
