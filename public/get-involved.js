const inquiryTypeSelect = document.getElementById('inquiryType');
const inquiryForm = document.getElementById('inquiryForm');
const inquiryTypeValue = document.getElementById('inquiryTypeValue');
const inquiryOrganizationInput = document.getElementById('inquiryOrganization');
const givingRangeField = document.getElementById('givingRangeField');
const givingRangeSelect = document.getElementById('givingRange');
const universityProgramField = document.getElementById('universityProgramField');
const universityProgramInput = document.getElementById('universityProgram');
const inquiryCountrySelect = document.getElementById('inquiryCountry');
const otherCountryField = document.getElementById('otherCountryField');
const otherCountryInput = document.getElementById('otherCountry');

function updateInquiryFields() {
    const inquiryType = inquiryTypeSelect.value;
    const hasSelectedType = Boolean(inquiryType);
    const needsGivingRange = ['donor', 'funder'].includes(inquiryType);
    const isUniversity = inquiryType === 'university';
    const needsOrganization = ['funder', 'university', 'business'].includes(inquiryType);

    inquiryForm.hidden = !hasSelectedType;
    inquiryTypeValue.value = inquiryType;
    inquiryOrganizationInput.required = needsOrganization;

    givingRangeField.hidden = !needsGivingRange;
    givingRangeSelect.required = needsGivingRange;
    if (!needsGivingRange) givingRangeSelect.value = '';

    universityProgramField.hidden = !isUniversity;
    universityProgramInput.required = isUniversity;
    if (!isUniversity) universityProgramInput.value = '';

    document.getElementById('sourcePage').value = window.location.pathname;
}

function updateOtherCountryField() {
    const needsOtherCountry = inquiryCountrySelect.value === 'other';
    otherCountryField.hidden = !needsOtherCountry;
    otherCountryInput.required = needsOtherCountry;
    if (!needsOtherCountry) otherCountryInput.value = '';
}

function updateCheckboxGroupValidity(fieldName, message) {
    const choices = [...inquiryForm.querySelectorAll(`input[name="${fieldName}"]`)];
    const hasSelection = choices.some((choice) => choice.checked);
    if (choices.length) {
        choices[0].setCustomValidity(hasSelection ? '' : message);
    }
}

inquiryTypeSelect.addEventListener('change', updateInquiryFields);
inquiryCountrySelect.addEventListener('change', updateOtherCountryField);

inquiryForm.addEventListener('change', (event) => {
    if (event.target.matches('input[name="pillars"]')) {
        updateCheckboxGroupValidity('pillars', 'Select at least one pillar of interest.');
    }
    if (event.target.matches('input[name="supportTypes"]')) {
        updateCheckboxGroupValidity('supportTypes', 'Select at least one type of support.');
    }
});

// Keep the front-end preview from appearing to accept a real submission before
// the server-side validation and database route have been added.
inquiryForm.addEventListener('submit', (event) => {
    event.preventDefault();
    updateCheckboxGroupValidity('pillars', 'Select at least one pillar of interest.');
    updateCheckboxGroupValidity('supportTypes', 'Select at least one type of support.');
    inquiryForm.reportValidity();
});

// The brief calls for each pathway to open this page with its inquiry type set.
const allowedTypes = new Set(['donor', 'funder', 'university', 'business', 'volunteer/mentor', 'other']);
const requestedType = new URLSearchParams(window.location.search).get('type');
if (allowedTypes.has(requestedType)) {
    inquiryTypeSelect.value = requestedType;
}

updateInquiryFields();
updateOtherCountryField();
updateCheckboxGroupValidity('pillars', 'Select at least one pillar of interest.');
updateCheckboxGroupValidity('supportTypes', 'Select at least one type of support.');
