(() => {
    const MODE = 'copy-only';

    const content = document.getElementById('content');
    if (!content) return;

    document.body.classList.add('reader-protected');
    if (MODE === 'strict') document.body.classList.add('reader-no-select');

    // sự kiện có nằm trong vùng chữ truyện không
    const inStory = target => {
        const element = target?.nodeType === Node.ELEMENT_NODE ? target : target?.parentElement;
        if (!element) return false;
        //Không chặn trong ô nhập (tìm kiếm, ghi chú, hộp báo lỗi)
        if (element.closest('input, textarea, [contenteditable="true"], dialog')) return false;
        return Boolean(element.closest('#content, #readerChapterTitle, .chapter-hero'));
    };

    const selectionInStory = () => {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed) return false;
        return inStory(selection.anchorNode) || inStory(selection.focusNode);
    };

    // 1. chan copy / cut
    ['copy', 'cut'].forEach(type => {
        document.addEventListener(type, event => {
            if (!selectionInStory()) return;
            event.preventDefault();
            event.clipboardData?.setData('text/plain', '');
            showToast('Nội dung truyện không thể sao chép.');
        });
    });

    // 2. chặn chuột phải / menu nhấn giữ trong vùng chữ
    document.addEventListener('contextmenu', event => {
        if (inStory(event.target)) event.preventDefault();
    });

    // 3.Chặn kéo thả chữ
    document.addEventListener('dragstart', event => {
        if (inStory(event.target)) event.preventDefault();
    });

    // 4. Mức strict: chặn bắt đầu bôi đen
    if (MODE === 'strict') {
        document.addEventListener('selectstart', event => {
            if (inStory(event.target)) event.preventDefault();
        });
    }

    // 5. chặn phím tắt Ctrl/Cmd + C,X,A,S,P,U
    document.addEventListener('keydown', event => {
        if (!(event.ctrlKey || event.metaKey)) return;
        if (document.activeElement?.matches?.('input, textarea, [contenteditable="true"]')) return;

        const key = event.key.toLowerCase();
        if (['c', 'x'].includes(key) && selectionInStory()) {
            event.preventDefault();
            showToast('Nội dung truyện không thể sao chép.');
        } else if (['a', 's', 'p', 'u'].includes(key)) {
            event.preventDefault();
        }
    });

    let toastTimer;
    function showToast(message) {
        let toast = document.getElementById('readerProtectToast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'readerProtectToast';
            toast.className = 'reader-protect-toast';
            toast.setAttribute('role', 'status');
            document.body.append(toast);
        }
        toast.textContent = message;
        toast.classList.add('is-visible');
        window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 1800);
    }
})();