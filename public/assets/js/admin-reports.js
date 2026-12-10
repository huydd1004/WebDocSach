(() => {
  const API_BASE = 'https://webdocsach-data-api.huydd12401.workers.dev';
  const TYPE_LABELS = {
    typo: 'Chính tả',
    translation: 'Dịch sai',
    missing: 'Thiếu đoạn',
    duplicate: 'Lặp đoạn',
    'wrong-chapter': 'Sai chương',
    image: 'Ảnh lỗi',
    format: 'Trình bày',
    other: 'Khác'
  };

  const $ = id => document.getElementById(id);
  const tokenInput = $('adminToken');
  const bookSelect = $('singleChapterBook');
  const chapterInput = $('singleChapterNumber');
  const contentInput = $('singleChapterContent');
  const loadChapterButton = $('loadExistingChapterButton');
  const panel = $('chapterReportsPanel');
  const list = $('chapterReportsList');
  const hint = $('chapterReportsHint');
  const countEl = $('chapterReportsCount');
  const badge = $('reportBadge');
  const refreshButton = $('refreshReportsButton');

  if (!panel || !tokenInput || !bookSelect || !chapterInput || !contentInput) return;

  let lastData = { total: 0, counts: {}, reports: [] };
  let tokenTimer;

  const getToken = () => tokenInput.value.trim();

  async function api(path, options = {}) {
    const response = await fetch(`${API_BASE}${path}`, {
      ...options,
      cache: 'no-store',
      headers: { Authorization: `Bearer ${getToken()}`, ...(options.headers || {}) }
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Lỗi ${response.status}`);
    return result;
  }

  function bookTitle(bookId) {
    const option = [...bookSelect.options].find(item => item.value === bookId);
    return option ? option.textContent.trim() : bookId;
  }

  function formatTime(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('vi-VN', {
      day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
    });
  }

  function updateBadge(total) {
    if (!badge) return;
    badge.textContent = total > 99 ? '99+' : String(total);
    badge.hidden = total === 0;
  }

  // Tìm đoạn bị báo lỗi trong ô soạn thảo và bôi đen nó
  function findInEditor(report) {
    const text = contentInput.value;
    let start = -1;
    let length = 0;

    if (report.quote) {
      start = text.indexOf(report.quote);
      length = report.quote.length;
      if (start < 0 && report.quote.length > 40) {
        const head = report.quote.slice(0, 40);
        start = text.indexOf(head);
        length = head.length;
      }
    }

    // Không tìm thấy chữ thì dùng vị trí đoạn văn
    if (start < 0 && Number.isInteger(report.paragraphIndex)) {
      const block = text.split(/\n\s*\n+/)[report.paragraphIndex];
      if (block) {
        start = text.indexOf(block);
        length = block.length;
      }
    }

    if (start < 0) {
      alert('Không tìm thấy đoạn này trong nội dung. Có thể bạn đã sửa rồi.');
      return;
    }

    contentInput.focus();
    contentInput.setSelectionRange(start, start + length);
    const ratio = start / Math.max(text.length, 1);
    contentInput.scrollTop = ratio * contentInput.scrollHeight - contentInput.clientHeight / 3;
  }

  function applySuggestion(report) {
    const text = contentInput.value;
    const index = text.indexOf(report.quote);
    if (index < 0) {
      alert('Không tìm thấy nguyên văn đoạn được báo cáo, hãy sửa tay.');
      return;
    }
    contentInput.value = text.slice(0, index) + report.suggestion + text.slice(index + report.quote.length);
    contentInput.dispatchEvent(new Event('input', { bubbles: true })); // để lưu nháp + đếm chữ cập nhật
    contentInput.focus();
    contentInput.setSelectionRange(index, index + report.suggestion.length);
  }

  async function resolveReport(report, row) {
    row.classList.add('is-busy');
    try {
      await api(`/reports?key=${encodeURIComponent(report.key)}`, { method: 'DELETE' });
      await loadReports();
    } catch (error) {
      row.classList.remove('is-busy');
      alert(error.message);
    }
  }

  function makeButton(label, onClick, className = '') {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    if (className) element.className = className;
    element.addEventListener('click', onClick);
    return element;
  }

  // Chưa mở chương: danh sách các chương có báo cáo
  function renderOverview() {
    const groups = Object.entries(lastData.counts || {}).sort((a, b) => b[1] - a[1]);
    countEl.textContent = lastData.total ? `(${lastData.total})` : '';
    hint.textContent = groups.length ? 'Bấm vào một chương để mở ra sửa.' : 'Chưa có báo cáo nào.';

    list.replaceChildren(...groups.map(([group, count]) => {
      const [bookId, chapter] = group.split('/');
      const item = document.createElement('li');
      item.className = 'studio-report-group';
      item.append(makeButton(`${bookTitle(bookId)}: chương ${chapter} (${count} báo cáo)`, () => {
        bookSelect.value = bookId;
        bookSelect.dispatchEvent(new Event('change', { bubbles: true }));
        chapterInput.value = chapter;
        chapterInput.dispatchEvent(new Event('input', { bubbles: true }));
        loadChapterButton?.click();
      }));
      return item;
    }));
  }

  // Đang sửa chương: chi tiết từng báo cáo
  function renderChapterReports(bookId, chapter) {
    const reports = (lastData.reports || [])
      .filter(report => report.bookId === bookId && Number(report.chapter) === chapter)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

    countEl.textContent = reports.length ? `(${reports.length})` : '';
    hint.textContent = reports.length
      ? 'Sửa xong và bấm "Tải chương lên R2" rồi mới bấm "Đã xử lý".'
      : 'Chương này không có báo cáo nào.';

    list.replaceChildren(...reports.map(report => {
      const item = document.createElement('li');
      item.className = 'studio-report';

      const meta = document.createElement('div');
      meta.className = 'studio-report-meta';
      const tag = document.createElement('b');
      tag.textContent = TYPE_LABELS[report.type] || report.type;
      const time = document.createElement('time');
      time.textContent = formatTime(report.createdAt);
      meta.append(tag, time);
      item.append(meta);

      if (report.quote) {
        const quote = document.createElement('blockquote');
        quote.textContent = report.quote;
        item.append(quote);
      }
      if (report.suggestion) {
        const suggestion = document.createElement('p');
        suggestion.className = 'studio-report-suggestion';
        suggestion.textContent = `Sửa thành: ${report.suggestion}`;
        item.append(suggestion);
      }
      if (report.note) {
        const note = document.createElement('p');
        note.className = 'studio-report-note';
        note.textContent = report.note;
        item.append(note);
      }

      const actions = document.createElement('div');
      actions.className = 'studio-report-actions';
      if (report.quote || Number.isInteger(report.paragraphIndex)) {
        actions.append(makeButton('Tìm trong bài', () => findInEditor(report)));
      }
      if (report.quote && report.suggestion) {
        actions.append(makeButton('Áp dụng gợi ý', () => applySuggestion(report)));
      }
      actions.append(makeButton('Đã xử lý', () => resolveReport(report, item), 'is-resolve'));
      item.append(actions);
      return item;
    }));
  }

  function render() {
    if (panel.hidden) return;
    const bookId = bookSelect.value;
    const chapter = Number(chapterInput.value);
    const editing = bookId && Number.isInteger(chapter) && chapter > 0 && contentInput.value.trim();
    if (editing) renderChapterReports(bookId, chapter);
    else renderOverview();
  }

  async function loadReports() {
    if (!getToken()) {
      panel.hidden = true;
      updateBadge(0);
      return;
    }
    try {
      lastData = await api('/reports');
      updateBadge(lastData.total || 0);
      panel.hidden = false;
      render();
    } catch (error) {
      panel.hidden = false;
      countEl.textContent = '';
      hint.textContent = `Không tải được báo cáo: ${error.message}`;
      list.replaceChildren();
    }
  }

  refreshButton?.addEventListener('click', loadReports);

  // Gõ hoặc dán token xong thì tự tải (chờ 600ms sau lần gõ cuối)
  tokenInput.addEventListener('input', () => {
    window.clearTimeout(tokenTimer);
    tokenTimer = window.setTimeout(loadReports, 600);
  });

  bookSelect.addEventListener('change', render);
  chapterInput.addEventListener('input', render);

  // Danh sách truyện tải xong thì vẽ lại để hiện đúng tên truyện
  new MutationObserver(render).observe(bookSelect, { childList: true });

  // Sau khi bấm "Mở chương để sửa", chờ nạp xong rồi vẽ lại
  loadChapterButton?.addEventListener('click', () => {
    const observer = new MutationObserver(() => {
      if (!loadChapterButton.disabled) {
        observer.disconnect();
        render();
      }
    });
    observer.observe(loadChapterButton, { attributes: true, attributeFilter: ['disabled'] });
  });

  // Tự tải lại mỗi 2 phút khi tab đang mở
  window.setInterval(() => {
    if (document.visibilityState === 'visible') loadReports();
  }, 120000);

  loadReports();
})();
