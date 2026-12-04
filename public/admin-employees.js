// Asks staff to confirm consequential employee actions before the form submits.

document.addEventListener('submit',event=>{const form=event.target.closest('.employee-action-form');if(form&&!window.confirm(form.dataset.confirm||'Confirm this action?'))event.preventDefault()});
