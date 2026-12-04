// Handles inline edits inside the CMS preview and communicates supported field changes to the parent editor.

document.addEventListener('DOMContentLoaded', () => {
    const keyScript = document.getElementById('cms-editor-keys');
    if (!keyScript || window.parent === window) return;

    let editableKeys;
    try {
        editableKeys = new Set(JSON.parse(keyScript.textContent));
    } catch {
        return;
    }

    const targets = new Map();
    const buttons = new Map();
    document.querySelectorAll('[data-cms-field], [data-dynamic-field], [data-cms-image-field]').forEach(element => {
        const fieldKey = element.dataset.cmsField || element.dataset.dynamicField || element.dataset.cmsImageField;
        if (!editableKeys.has(fieldKey)) return;
        element.classList.add('cms-inline-edit-target');
        if (!targets.has(fieldKey)) targets.set(fieldKey, []);
        targets.get(fieldKey).push(element);

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'cms-inline-edit-button';
        button.setAttribute('aria-label', `Edit ${fieldKey.replace(/[._]/g, ' ')}`);
        button.title = `Edit ${fieldKey.replace(/[._]/g, ' ')}`;
        button.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 14.5V17h2.5L15.9 6.6l-2.5-2.5L3 14.5Zm14.7-9.8a.66.66 0 0 0 0-.9l-1.5-1.5a.66.66 0 0 0-.9 0l-1.2 1.2 2.5 2.5 1.1-1.3Z"/></svg>';
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            if (element instanceof HTMLImageElement || element.dataset.cmsImageField) {
                window.parent.postMessage({ type: 'cms-edit-image', fieldKey }, window.location.origin);
            } else {
                beginTextEdit(fieldKey, element);
            }
        });
        button.addEventListener('focus', () => setActive(fieldKey));
        document.body.append(button);
        buttons.set(element, button);

        element.addEventListener('mouseenter', () => setActive(fieldKey));
        element.addEventListener('focusin', () => setActive(fieldKey));
    });

    // Send the current editable text to the parent editor so its form stays current.
    function publishText(fieldKey, element) {
        const value = element.innerText;
        (targets.get(fieldKey) || []).forEach(target => {
            if (target !== element && !target.isContentEditable) target.textContent = value;
        });
        window.parent.postMessage({
            type: 'cms-field-value',
            fieldKey,
            value
        }, window.location.origin);
    }

    // Make the selected preview field editable and attach handlers for changes.
    function beginTextEdit(fieldKey, element) {
        setActive(fieldKey);
        element.contentEditable = 'true';
        element.classList.add('cms-inline-editing');
        element.focus();
        const range = document.createRange();
        range.selectNodeContents(element);
        range.collapse(false);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);

        if (!element.dataset.cmsEditBound) {
            element.dataset.cmsEditBound = 'true';
            element.addEventListener('input', () => publishText(fieldKey, element));
            element.addEventListener('blur', () => {
                element.contentEditable = 'false';
                element.classList.remove('cms-inline-editing');
                publishText(fieldKey, element);
            });
        }
    }

    // Track the focused CMS field so the correct edit control is visible.
    function setActive(fieldKey) {
        for (const [key, fieldTargets] of targets) {
            fieldTargets.forEach(target => target.classList.toggle('cms-inline-edit-active', key === fieldKey));
        }
        for (const [target, button] of buttons) {
            const isVisibleTarget = targets.get(fieldKey)?.includes(target) && target.getClientRects().length > 0;
            button.classList.toggle('is-visible', Boolean(isVisibleTarget));
            if (isVisibleTarget) positionButton(target, button);
        }
    }

    // Place the edit action beside the content it changes.
    function positionButton(target, button) {
        const rect = target.getBoundingClientRect();
        button.style.left = `${Math.max(8, rect.left + window.scrollX + rect.width - 40)}px`;
        button.style.top = `${Math.max(8, rect.top + window.scrollY + 8)}px`;
    }

    document.addEventListener('click', event => {
        if (event.target.closest('.cms-inline-edit-button')) return;
        const target = event.target.closest('.cms-inline-edit-target');
        if (!target || target.isContentEditable) return;
        event.preventDefault();
        event.stopPropagation();
        const fieldKey = target.dataset.cmsField || target.dataset.dynamicField || target.dataset.cmsImageField;
        setActive(fieldKey);
    }, true);

    window.addEventListener('scroll', () => {
        for (const [target, button] of buttons) {
            if (button.classList.contains('is-visible')) positionButton(target, button);
        }
    }, true);
    window.addEventListener('resize', () => {
        for (const [target, button] of buttons) {
            if (button.classList.contains('is-visible')) positionButton(target, button);
        }
    });

    window.addEventListener('message', event => {
        if (event.origin !== window.location.origin || event.source !== window.parent) return;
        const message = event.data;
        if (!message || typeof message.fieldKey !== 'string') return;
        const fieldTargets = targets.get(message.fieldKey) || [];

        if (message.type === 'cms-field-value' && typeof message.value === 'string') {
            fieldTargets.forEach(target => { target.textContent = message.value; });
        } else if (message.type === 'cms-image-value' && typeof message.value === 'string') {
            fieldTargets.forEach(target => {
                if (target instanceof HTMLImageElement) {
                    target.src = message.value;
                    if (typeof message.altText === 'string') target.alt = message.altText;
                } else if (target.dataset.cmsImageField) {
                    target.style.backgroundImage = `url("${message.value.replace(/["\\]/g, '')}")`;
                    target.textContent = '';
                }
            });
        }
    });
});
