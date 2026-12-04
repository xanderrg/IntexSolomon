document.addEventListener('DOMContentLoaded', () => {
  const sidebar = document.querySelector('.admin-side-nav');
  const cue = sidebar?.querySelector('.admin-side-nav__scroll-cue');
  if (!sidebar || !cue) return;

  const updateCue = () => {
    const canScroll = sidebar.scrollHeight > sidebar.clientHeight + 2;
    const atBottom = sidebar.scrollTop + sidebar.clientHeight >= sidebar.scrollHeight - 3;
    cue.hidden = !canScroll || atBottom || window.matchMedia('(max-width: 760px)').matches;
  };

  cue.addEventListener('click', () => {
    sidebar.scrollBy({ top: Math.max(120, sidebar.clientHeight * 0.65), behavior: 'smooth' });
  });
  sidebar.addEventListener('scroll', updateCue, { passive: true });
  window.addEventListener('resize', updateCue);
  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(updateCue);
    observer.observe(sidebar);
    observer.observe(sidebar.querySelector('nav'));
    observer.observe(sidebar.querySelector('.admin-side-nav__footer'));
  }
  updateCue();
});
