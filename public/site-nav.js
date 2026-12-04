// Toggles public navigation on narrow screens and keeps the navigation button’s expanded state current.

(() => {
    const button = document.querySelector('.site-menu-toggle');
    const navigation = document.getElementById('site-nav');
    if (!button || !navigation) return;

    const setExpanded = (expanded) => {
        button.setAttribute('aria-expanded', String(expanded));
        button.setAttribute('aria-label', expanded ? 'Close navigation menu' : 'Open navigation menu');
        navigation.classList.toggle('is-open', expanded);
    };

    button.addEventListener('click', () => {
        setExpanded(button.getAttribute('aria-expanded') !== 'true');
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && button.getAttribute('aria-expanded') === 'true') {
            setExpanded(false);
            button.focus();
        }
    });
    window.addEventListener('resize', () => {
        if (window.innerWidth > 760) setExpanded(false);
    });
})();
