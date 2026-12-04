// Controls the admin sidebar on small screens and keeps the menu state available to assistive technology.

document.addEventListener('DOMContentLoaded', () => {
  const sidebar = document.querySelector('.admin-side-nav');
  if (!sidebar) return;

  const cue = sidebar.querySelector('.admin-side-nav__scroll-cue');
  const toggle = sidebar.querySelector('.admin-side-nav__menu-toggle');
  const mobile = window.matchMedia('(max-width: 760px)');

  const updateCue = () => {
    if (!cue) return;
    const canScroll = sidebar.scrollHeight > sidebar.clientHeight + 2;
    const atBottom = sidebar.scrollTop + sidebar.clientHeight >= sidebar.scrollHeight - 3;
    cue.hidden = !canScroll || atBottom || mobile.matches;
  };

  if (cue) {
    cue.addEventListener('click', () => {
      sidebar.scrollBy({ top: Math.max(120, sidebar.clientHeight * 0.65), behavior: 'smooth' });
    });
    sidebar.addEventListener('scroll', updateCue, { passive: true });
  }

  toggle?.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    sidebar.classList.toggle('is-mobile-open', open);
  });

  mobile.addEventListener?.('change', () => {
    toggle?.setAttribute('aria-expanded', 'false');
    sidebar.classList.remove('is-mobile-open');
    updateCue();
  });
  window.addEventListener('resize', updateCue);
  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(updateCue);
    observer.observe(sidebar);
    const nav = sidebar.querySelector('nav');
    const footer = sidebar.querySelector('.admin-side-nav__footer');
    if (nav) observer.observe(nav);
    if (footer) observer.observe(footer);
  }
  updateCue();
});
