document.addEventListener('DOMContentLoaded', () => {
    const frame = document.getElementById('cms-live-preview');
    const panel = document.querySelector('.cms-field-panel');
    if (!frame || !panel) return;

    const send = message => {
        if (frame.contentWindow) frame.contentWindow.postMessage(message, window.location.origin);
    };

    const editorFor = fieldKey => panel.querySelector(`[data-field-key="${CSS.escape(fieldKey)}"]`);

    window.addEventListener('message', event => {
        if (event.origin !== window.location.origin || event.source !== frame.contentWindow) return;
        if (event.data?.type !== 'cms-edit-field' || typeof event.data.fieldKey !== 'string') return;

        const editor = editorFor(event.data.fieldKey);
        if (!editor) return;
        panel.querySelectorAll('.cms-field--active').forEach(item => item.classList.remove('cms-field--active'));
        editor.classList.add('cms-field--active');
        editor.scrollIntoView({ behavior: 'smooth', block: 'center' });

        const textInput = editor.querySelector('textarea');
        if (textInput) textInput.focus({ preventScroll: true });
        else editor.querySelector('.cms-choose-photo')?.click();
    });

    panel.querySelectorAll('.cms-field[data-field-key]').forEach(editor => {
        const fieldKey = editor.dataset.fieldKey;
        editor.addEventListener('focusin', () => send({ type: 'cms-highlight-field', fieldKey }));
        editor.addEventListener('input', event => {
            if (event.target.matches('textarea')) {
                send({ type: 'cms-field-value', fieldKey, value: event.target.value });
            }
        });
    });

    frame.addEventListener('load', () => {
        panel.querySelectorAll('.cms-field[data-field-key]').forEach(editor => {
            const input = editor.querySelector('textarea');
            if (input) send({ type: 'cms-field-value', fieldKey: editor.dataset.fieldKey, value: input.value });
        });
    });
});
