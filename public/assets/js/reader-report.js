(() => {
    const API_BASE = 'https://webdocsach-data-api.huydd12401.workers.dev';
    const LONG_PRESS_MS = 550;
    const MOVE_TOLERANCE = 10;
    const SENT_KEY = 'readerSentReports';

    const content = document.getElementById('content');
    const dialog = document.getElementById('reportDialog');
    const form = document.getElementById('reportForm');
    const quoteBox = document.getElementById('reportQuote');
    const suggestionField = document.getElementById('reportSuggestionField');
    const suggestionInput = document.getElementById('reportSuggestion');
    const noteInput = document.getElementById('reportNote');
    const noteRequired = document.getElementById('reportNoteRequired');
    const statusEl = document.getElementById('reportStatus');
    const submitButton = document.getElementById('reportSubmit');
    const selectionTools = document.getElementById('readerSelectionTools');

    if (!content || !dialog || !form) return;

    let context = null;
    let press = null;
    let waitingForRelease = false; // vừa nhấn giữ xong, chờ thả tay
    let swallowUntil = 0;           // nuốt click trong khoảng ngắn sau khi thả tay

    // currentBook, currentChapter là biến toàn cục trong script.js
    const getBookId = () => (typeof currentBook !== 'undefined' ? currentBook : '');
    const getChapter = () => (typeof currentChapter !== 'undefined' ? Number(currentChapter) : 0);
    const getParagraphs = () => [...content.querySelectorAll('p')];

    function updateFieldsForType() {
        const type = form.elements.type.value;
        suggestionField.hidden = !['typo', 'translation'].includes(type);
        noteRequired.hidden = type !== 'other';
    }

    function clearTarget() {
        content.querySelectorAll('.is-report-target').forEach(p => p.classList.remove('is-report-target'));
    }

    function openReport({ quote = '', paragraphIndex = null, element = null, type = 'typo' } = {}) {
        context = { quote: quote.trim().slice(0, 600), paragraphIndex };

        form.reset();
        form.elements.type.value = type;
        quoteBox.textContent = context.quote;
        quoteBox.hidden = !context.quote;
        statusEl.textContent = '';
        statusEl.className = 'report-status';
        submitButton.disabled = false;
        updateFieldsForType();

        clearTarget();
        element?.classList.add('is-report-target');
        dialog.showModal();
    }

    dialog.addEventListener('close', () => {
        clearTarget();
        context = null;
    });

    dialog.addEventListener('click', event => {
        if (event.target.closest('[data-report-close]') || event.target === dialog) dialog.close();
    });

    form.addEventListener('change', event => {
        if (event.target.name === 'type') updateFieldsForType();
    });

    // cách 1: bôi đen chữ rồi bấm 'báo lỗi'
    selectionTools?.addEventListener('click', event => {
        if (!event.target.closest('[data-report-action]')) return;

        const selection = window.getSelection();
        const text = selection?.toString() || '';
        const anchor = selection?.anchorNode;
        const paragraph = (anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement)?.closest('p');

        selection?.removeAllRanges();
        selectionTools.hidden = true;

        openReport({
            quote: text,
            paragraphIndex: paragraph ? getParagraphs().indexOf(paragraph) : null,
            element: paragraph
        });
    });

    // cách 2: nhẫn giữ một đoạn
    function cancelPress() {
        if (press) window.clearTimeout(press.timer);
        press = null;
    }

    content.addEventListener('pointerdown', event => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        const paragraph = event.target.closest('p');
        if (!paragraph || !content.contains(paragraph) || event.target.closest('mark')) return;

        cancelPress();
        press = {
            x: event.clientX,
            y: event.clientY,
            timer: window.setTimeout(() => {
                press = null;
                // trình duyệt đã tự bôi đen chữ (Android) thì để thanh công cụ xử lý
                if (window.getSelection()?.toString().trim()) return;

                waitingForRelease = true;
                navigator.vibrate?.(12);
                openReport({
                    quote: paragraph.textContent,
                    paragraphIndex: getParagraphs().indexOf(paragraph),
                    element: paragraph
                });
            }, LONG_PRESS_MS)
        };
    });

    content.addEventListener('pointermove', event => {
        if (!press) return;
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > MOVE_TOLERANCE) cancelPress();
    });

    ['pointerup', 'pointercancel', 'pointerleave'].forEach(name => {
        content.addEventListener(name, cancelPress);
    });
    window.addEventListener('scroll', cancelPress, { passive: true });

    // Sau khi nhấn giữ, nuốt cú click sinh ra lúc thả tay
    // (để không lật trang và không đóng ngay hộp thoại vừa mở)
    document.addEventListener('pointerup', () => {
        if (!waitingForRelease) return;
        waitingForRelease = false;
        swallowUntil = performance.now() + 400;
    }, true);

    document.addEventListener('click', event => {
        if (performance.now() > swallowUntil) return;
        swallowUntil = 0;
        event.preventDefault();
        event.stopPropagation();
    }, true);

    // cách 3: báo lỗi cả chương
    document.getElementById('reportChapterButton')?.addEventListener('click', () => {
        openReport({ type: 'wrong-chapter' });
    });

    // gửi báo cáo
    function getSentList() {
        try { return JSON.parse(localStorage.getItem(SENT_KEY)) || []; } catch { return []; }
    }

    function setStatus(text, kind = '') {
        statusEl.textContent = text;
        statusEl.className = `report-status${kind ? ` is-${kind}` : ''}`;
    }

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!context) return;

        const type = form.elements.type.value;
        const note = noteInput.value.trim();

        if ((type === 'other' || !context.quote) && !note) {
            setStatus('Hãy mô tả vấn đề bạn gặp.', 'error');
            noteInput.focus();
            return;
        }

        const payload = {
            bookId: getBookId(),
            chapter: getChapter(),
            type,
            quote: context.quote,
            suggestion: suggestionField.hidden ? '' : suggestionInput.value.trim(),
            note,
            paragraphIndex: context.paragraphIndex
        };

        // chặn gửi trùng cùng đoạn, cùng loại lỗi
        const fingerprint = `${payload.bookId}:${payload.chapter}:${type}:${payload.quote.slice(0, 80)}`;
        const sent = getSentList();
        if (sent.includes(fingerprint)) {
            setStatus('Bạn đã báo lỗi này rồi. Cảm ơn bạn!', 'success');
            return;
        }

        submitButton.disabled = true;
        setStatus('Đang gửi...');

        try {
            const response = await fetch(`${API_BASE}/reports`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.error || 'Không gửi được báo cáo.');

            localStorage.setItem(SENT_KEY, JSON.stringify([fingerprint, ...sent].slice(0, 200)));
            setStatus('Đã gửi. Cảm ơn bạn đã báo lỗi!', 'success');
            window.setTimeout(() => dialog.close(), 1200);
        } catch (error) {
            setStatus(error.message || 'Không gửi được, thử lại sau nhé.', 'error');
            submitButton.disabled = false;
        }
    });
})();