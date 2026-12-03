const pillarTrack = document.getElementById('impact_pillar_track');
const pillarSlides = Array.from(pillarTrack.children);
const previousPillar = document.querySelector('[data-pillar-previous]');
const nextPillar = document.querySelector('[data-pillar-next]');
let currentPillar = 0;

function updatePillarControls() {
    currentPillar = pillarSlides.reduce((nearest, slide, index) => {
        const distance = Math.abs(slide.offsetLeft - pillarTrack.scrollLeft);
        const nearestDistance = Math.abs(pillarSlides[nearest].offsetLeft - pillarTrack.scrollLeft);
        return distance < nearestDistance ? index : nearest;
    }, 0);
    previousPillar.setAttribute('aria-disabled', currentPillar === 0);
    nextPillar.setAttribute('aria-disabled', currentPillar === pillarSlides.length - 1);
}

function showPillar(index, behavior = 'auto') {
    const slide = pillarSlides[index];
    if (slide) pillarTrack.scrollTo({ left: slide.offsetLeft, behavior });
}

function openLegacyImpactLink() {
    const hash = window.location.hash;
    const isBusinessLink = /^#(?:businesses_section|business_card_\d+)$/.test(hash);
    if (!isBusinessLink && !/^#project_card_\d+$/.test(hash)) return;

    window.location.replace('#projects_section');
    showPillar(isBusinessLink ? pillarSlides.length - 1 : 0, 'instant');
}

previousPillar.addEventListener('click', () => showPillar(currentPillar - 1));
nextPillar.addEventListener('click', () => showPillar(currentPillar + 1));
pillarTrack.addEventListener('scroll', updatePillarControls, { passive: true });
window.addEventListener('hashchange', openLegacyImpactLink);
previousPillar.parentElement.hidden = false;
openLegacyImpactLink();
updatePillarControls();
