// Manages project selection, proposal upload, and submission feedback for university applicants.

const proposalForm = document.getElementById('universityProposalForm');
const proposalProjectId = document.getElementById('proposalProjectId');
const proposalStatus = document.getElementById('universityProposalStatus');
const proposalSubmitButton = document.getElementById('submitUniversityProposal');
const proposalSuccessDialog = document.getElementById('universityProposalSuccessDialog');
let activeOpportunityButton = null;

document.querySelector('[data-close-proposal-success]')?.addEventListener('click', () => {
    proposalSuccessDialog?.close();
});

// Display in-progress, success, or error feedback near the proposal form.
function showProposalStatus(message, isError = false) {
    if (!proposalStatus) return;
    proposalStatus.textContent = message;
    proposalStatus.hidden = !message;
    proposalStatus.classList.toggle('university-proposal-status--error', isError);
    proposalStatus.setAttribute('role', isError ? 'alert' : 'status');
}

document.querySelectorAll('[data-apply-project]').forEach((button) => {
    // Copy the selected opportunity into the proposal form.
    button.addEventListener('click', () => {
        if (!proposalForm) return;
        activeOpportunityButton = button;
        proposalProjectId.value = button.dataset.projectId || '';
        document.getElementById('proposalProjectTitle').textContent = button.dataset.projectTitle || '';
        document.getElementById('proposalProjectPillar').textContent = button.dataset.projectPillar || '';
        document.getElementById('proposalProjectDescription').textContent = button.dataset.projectDescription || '';
        document.getElementById('proposalPillar').value = button.dataset.projectPillar || '';
        showProposalStatus('');
        proposalForm.hidden = false;
        proposalForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
        document.getElementById('university_proposal_heading')?.focus({ preventScroll: true });
    });
});

document.querySelector('[data-cancel-proposal]')?.addEventListener('click', () => {
    if (!proposalForm) return;
    proposalForm.reset();
    proposalForm.hidden = true;
    showProposalStatus('');
    activeOpportunityButton?.focus();
});

// Send the proposal form as multipart data so text fields and the attachment arrive together.
proposalForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!proposalForm.reportValidity()) return;

    proposalSubmitButton.disabled = true;
    proposalSubmitButton.textContent = 'Uploading proposal…';
    showProposalStatus('Uploading your document and submitting your proposal. Please keep this page open.');

    try {
        const response = await fetch('/api/university-proposals', {
            method: 'POST',
            body: new FormData(proposalForm)
        });
        const result = await response.json();
        if (!response.ok || result.ok !== true) throw new Error(result.error || 'Unable to submit the proposal.');

        const selectedProjectId = proposalProjectId.value;
        proposalForm.reset();
        proposalProjectId.value = selectedProjectId;
        showProposalStatus(result.message || 'Your proposal was submitted successfully.');
        if (proposalSuccessDialog?.showModal) proposalSuccessDialog.showModal();
        else window.alert(result.message || 'Your proposal was submitted successfully.');
    } catch (error) {
        showProposalStatus(error.message, true);
    } finally {
        proposalSubmitButton.disabled = false;
        proposalSubmitButton.textContent = 'Send proposal';
    }
});
