// Applies inquiry type rules and submits the public inquiry form, displaying the server’s validation and success feedback.

const inquiryTypeSelect = document.getElementById('inquiryType');
const inquiryForm = document.getElementById('inquiryForm');
const inquiryTypeStatus = document.getElementById('inquiryTypeStatus');
const inquiryTypeValue = document.getElementById('inquiryTypeValue');
const inquiryOrganizationInput = document.getElementById('inquiryOrganization');
const inquiryOrganizationField = document.getElementById('inquiryOrganizationField');
const inquiryRoleInput = document.getElementById('inquiryRole');
const inquiryRoleField = document.getElementById('inquiryRoleField');
const organizationRequiredIndicator = document.getElementById('organizationRequiredIndicator');
const organizationOptionalIndicator = document.getElementById('organizationOptionalIndicator');
const roleRequiredIndicator = document.getElementById('roleRequiredIndicator');
const roleOptionalIndicator = document.getElementById('roleOptionalIndicator');
const givingRangeField = document.getElementById('givingRangeField');
const givingRangeSelect = document.getElementById('givingRange');
const universityField = document.getElementById('universityField');
const universityInput = document.getElementById('universityInput');
const programField = document.getElementById('programField');
const programInput = document.getElementById('programInput');
const inquiryCountrySelect = document.getElementById('inquiryCountry');
const otherCountryField = document.getElementById('otherCountryField');
const otherCountryInput = document.getElementById('otherCountry');
const contactConsent = document.getElementById('contactConsent');
const inquirySubmitButton = document.getElementById('inquirySubmitButton');
const formPreviewNote = document.getElementById('formPreviewNote');

// Enable and require only the inputs that apply to the selected inquiry type.
function updateInquiryFields() {
    const inquiryType = inquiryTypeSelect.value;
    const hasSelectedType = Boolean(inquiryType);
    const needsGivingRange = ['donor', 'funder'].includes(inquiryType);
    const isUniversity = inquiryType === 'university';
    const needsOrganization = ['funder', 'business'].includes(inquiryType);
    const showsOrganization = needsOrganization || inquiryType === 'other';

    inquiryForm.hidden = !hasSelectedType;
    if (inquiryTypeStatus) {
        const selectedTypeLabel = inquiryTypeSelect.selectedOptions[0]?.textContent.trim();
        inquiryTypeStatus.textContent = hasSelectedType
            ? `The ${selectedTypeLabel} inquiry form is now available below.`
            : '';
    }
    inquiryTypeValue.value = inquiryType;
    inquiryOrganizationField.hidden = !showsOrganization;
    inquiryOrganizationInput.required = needsOrganization;
    inquiryRoleField.hidden = !showsOrganization;
    inquiryRoleInput.required = needsOrganization;
    organizationRequiredIndicator.hidden = !needsOrganization;
    organizationOptionalIndicator.hidden = needsOrganization;
    roleRequiredIndicator.hidden = !needsOrganization;
    roleOptionalIndicator.hidden = needsOrganization;
    if (!showsOrganization) {
        inquiryOrganizationInput.value = '';
        inquiryRoleInput.value = '';
    }

    givingRangeField.hidden = !needsGivingRange;
    givingRangeSelect.required = needsGivingRange;
    if (!needsGivingRange) givingRangeSelect.value = '';

    universityField.hidden = !isUniversity;
    universityInput.required = isUniversity;
    programField.hidden = !isUniversity;
    programInput.required = isUniversity;
    if (!isUniversity) {
        universityInput.value = '';
        programInput.value = '';
    }

    document.getElementById('sourcePage').value = window.location.pathname;
    updatePreviewSubmitState();
}

// Expose the free-text country input when the country list cannot describe the visitor’s location.
function updateOtherCountryField() {
    const needsOtherCountry = inquiryCountrySelect.value === 'other';
    otherCountryField.hidden = !needsOtherCountry;
    otherCountryInput.required = needsOtherCountry;
    if (!needsOtherCountry) otherCountryInput.value = '';
}

// Refresh the submit control based on the current inquiry form state.
function updatePreviewSubmitState() {
    if (!inquiryForm || !inquirySubmitButton || !contactConsent) return;
    inquirySubmitButton.disabled = !inquiryTypeSelect.value || !contactConsent.checked || !inquiryForm.checkValidity();
}

inquiryTypeSelect.addEventListener('change', updateInquiryFields);
inquiryForm.addEventListener('input', updatePreviewSubmitState);
inquiryForm.addEventListener('change', updatePreviewSubmitState);
inquiryCountrySelect.addEventListener('change', () => {
    updateOtherCountryField();
    updatePreviewSubmitState();
});

// Submit to the server only after browser-side required-field checks pass.
inquiryForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!inquiryForm.reportValidity()) return;

    inquirySubmitButton.disabled = true;
    inquirySubmitButton.textContent = 'Sending…';
    const payload = Object.fromEntries(new FormData(inquiryForm).entries());

    fetch('/api/inquiries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    })
        .then(async (response) => {
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || 'Unable to send your inquiry.');
            if (formPreviewNote) formPreviewNote.textContent = result.message;
            inquiryForm.reset();
            updateInquiryFields();
            updateOtherCountryField();
        })
        .catch((error) => {
            if (formPreviewNote) formPreviewNote.textContent = error.message;
        })
        .finally(() => {
            inquirySubmitButton.textContent = 'Send inquiry';
            updatePreviewSubmitState();
        });
});

// The brief calls for each pathway to open this page with its inquiry type set.
const allowedTypes = new Set(['donor', 'funder', 'university', 'business', 'volunteer/mentor', 'other']);
const requestedType = new URLSearchParams(window.location.search).get('type');
if (allowedTypes.has(requestedType)) {
    inquiryTypeSelect.value = requestedType;
}

updateInquiryFields();
updateOtherCountryField();
updatePreviewSubmitState();
