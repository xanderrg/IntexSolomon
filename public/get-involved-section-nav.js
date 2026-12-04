// Controls navigation between parts of Get Involved so visitors can reach the relevant section on smaller screens.

(() => {
    const nav = document.querySelector('.get-involved-main .page-section-nav');
    if (!nav) return;

    const links = Array.from(nav.querySelectorAll('a[href^="#"]'));
    const sections = links
        .map((link) => ({ link, section: document.getElementById(link.getAttribute('href').slice(1)) }))
        .filter((item) => item.section);
    if (!sections.length) return;

    let framePending = false;
    const updateActiveLink = () => {
        framePending = false;
        const marker = Math.max(nav.getBoundingClientRect().bottom + 24, window.innerHeight * 0.32);
        let active = sections[0];

        for (const item of sections) {
            const bounds = item.section.getBoundingClientRect();
            if (bounds.top <= marker) active = item;
            if (bounds.top > marker) break;
        }
        if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) {
            active = sections[sections.length - 1];
        }

        for (const item of sections) {
            const isActive = item === active;
            item.link.classList.toggle('is-active', isActive);
            if (isActive) item.link.setAttribute('aria-current', 'location');
            else item.link.removeAttribute('aria-current');
        }
    };

    const scheduleUpdate = () => {
        if (framePending) return;
        framePending = true;
        window.requestAnimationFrame(updateActiveLink);
    };

    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate);
    window.addEventListener('hashchange', scheduleUpdate);
    updateActiveLink();
})();
