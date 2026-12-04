// Expands and collapses project catalog details while keeping the accessibility state in sync.

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.project-catalog-toggle').forEach(button => {
    button.addEventListener('click', () => {
      const details = document.getElementById(button.getAttribute('aria-controls'));
      if (!details) return;
      const isOpening = button.getAttribute('aria-expanded') !== 'true';
      button.setAttribute('aria-expanded', String(isOpening));
      details.hidden = !isOpening;
      const text = button.querySelector('.project-catalog-toggle__text');
      const icon = button.querySelector('.project-catalog-toggle__icon');
      const label = isOpening ? button.dataset.openLabel : button.dataset.closedLabel;
      if (text) text.textContent = `${label} (${button.dataset.count})`;
      if (icon) icon.textContent = isOpening ? '▾' : '▸';
    });
  });
});
