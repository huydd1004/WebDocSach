const ALLOWED_ORIGINS = new Set([
  'https://huydd1004.github.io',
  'http://localhost:3000'
]);

const MAX_UPLOAD_SIZE = 20 * 1024 * 1024;
const MAX_SYNC_SIZE = 512 * 1024;
const ALLOWED_DATA_EXTENSIONS = new Set(['txt', 'json']);

const ALLOWED_IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);

const MAX_REPORT_SIZE = 4 * 1024;
const MAX_REPORT_LISTED = 200;
const BOOK_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const REPORT_KEY_PATTERN = /^_reports\/[A-Za-z0-9_-]{1,100}\/\d{1,6}\/[A-Za-z0-9-]{1,60}\.json$/;
const REPORT_TYPES = new Set([
  'typo', 'translation', 'missing', 'duplicate',
  'wrong-chapter', 'image', 'format', 'other'
]);

function hasAdminAccess(request, env) {
  const authorization = request.headers.get('Authorization') || '';
  const expectedAuthorization = env.ADMIN_TOKEN ? `Bearer ${env.ADMIN_TOKEN}` : '';

  return Boolean(expectedAuthorization && authorization === expectedAuthorization);
}

function isSafeObjectKey(key) {
  if (
    !key ||
    key.includes('\0') ||
    key.includes('\\')
  ) {
    return false;
  }

  const segments = key.split('/');

  const hasUnsafeSegment = segments.some(
    segment =>
      !segment ||
      segment === '.' ||
      segment === '..'
  );

  if (hasUnsafeSegment) {
    return false;
  }

  const extension = key
    .split('.')
    .pop()
    ?.toLowerCase();

  if (key.startsWith('data/')) {
    return ALLOWED_DATA_EXTENSIONS.has(
      extension
    );
  }

  if (key.startsWith('assets/images/')) {
    return ALLOWED_IMAGE_EXTENSIONS.has(
      extension
    );
  }

  return false;
}

function createCorsHeaders(origin) {
  const headers = new Headers({
    'Access-Control-Allow-Methods': 'GET, HEAD, PUT, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  });

  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
  }

  return headers;
}

function createJsonResponse(data, status, origin) {
  const headers = createCorsHeaders(origin);

  headers.set(
    'Content-Type',
    'application/json; charset=utf-8'
  );

  return new Response(
    JSON.stringify(data, null, 2),
    {
      status,
      headers
    }
  );
}

function getSyncSecret(request) {
  const authorization = request.headers.get('Authorization') || '';
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  const secret = match?.[1]?.trim() || '';

  if (secret.length < 12 || secret.length > 128) {
    return '';
  }

  return secret;
}

async function hashSyncSecret(secret) {
  const bytes = new TextEncoder().encode(secret);
  const digest = await crypto.subtle.digest('SHA-256', bytes);

  return Array.from(new Uint8Array(digest))
    .map(value => value.toString(16).padStart(2, '0'))
    .join('');
}

async function handleSyncRequest(request, env, origin) {
  const secret = getSyncSecret(request);
  if (!secret) {
    return createJsonResponse({
      error: 'Mã đồng bộ phải có ít nhất 12 ký tự'
    }, 401, origin);
  }

  const objectKey = `_sync/${await hashSyncSecret(secret)}.json`;

  if (request.method === 'PUT') {
    const contentLength = Number(request.headers.get('Content-Length') || 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_SYNC_SIZE) {
      return createJsonResponse({
        error: 'Dữ liệu đồng bộ vượt quá giới hạn 512KB'
      }, 413, origin);
    }

    let payload;
    try {
      payload = await request.json();
    } catch {
      return createJsonResponse({ error: 'Dữ liệu đồng bộ không hợp lệ' }, 400, origin);
    }

    if (!payload || payload.app !== 'WebDocSach' || typeof payload.data !== 'object') {
      return createJsonResponse({ error: 'Sai định dạng dữ liệu đồng bộ' }, 400, origin);
    }

    const serialized = JSON.stringify({
      ...payload,
      syncedAt: new Date().toISOString()
    });

    if (new TextEncoder().encode(serialized).byteLength > MAX_SYNC_SIZE) {
      return createJsonResponse({
        error: 'Dữ liệu đồng bộ vượt quá giới hạn 512KB'
      }, 413, origin);
    }

    await env.BOOKS_BUCKET.put(objectKey, serialized, {
      httpMetadata: {
        contentType: 'application/json; charset=utf-8',
        cacheControl: 'no-store'
      }
    });

    return createJsonResponse({ success: true }, 200, origin);
  }

  const object = request.method === 'HEAD'
    ? await env.BOOKS_BUCKET.head(objectKey)
    : await env.BOOKS_BUCKET.get(objectKey);

  if (!object) {
    return createJsonResponse({ error: 'Chưa có dữ liệu đồng bộ' }, 404, origin);
  }

  const headers = createCorsHeaders(origin);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');

  return new Response(request.method === 'HEAD' ? null : object.body, {
    status: 200,
    headers
  });
}

function cleanText(value, maxLength) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}

async function createReport(request, env, origin) {
  if (env.REPORT_LIMITER) {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const { success } = await env.REPORT_LIMITER.limit({ key: ip });
    if (!success) {
      return createJsonResponse({ error: "Bạn gửi báo cáo hơi nhanh, hãy thử lại sau 1 phút." }, 429, origin);
    }
  }

  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > MAX_REPORT_SIZE) {
    return createJsonResponse({ error: 'Báo cáo quá dài' }, 413, origin);
  }

  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_REPORT_SIZE) {
    return createJsonResponse({ error: 'Báo cáo quá dài' }, 413, origin);
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return createJsonResponse({ error: 'Dữ liệu báo cáo không hợp lệ' }, 400, origin);
  }

  const bookId = cleanText(payload?.bookId, 100);
  const chapter = Number(payload?.chapter);
  const type = cleanText(payload?.type, 30);

  if (
    !BOOK_ID_PATTERN.test(bookId) ||
    !Number.isInteger(chapter) || chapter < 1 || chapter > 999999 ||
    !REPORT_TYPES.has(type)
  ) {
    return createJsonResponse({ error: 'Thiếu thông tin truyện, chương hoặc loại lỗi' }, 400, origin);
  }

  // chỉ nhận báo cáo cho truyện có thật
  const bookExists = await env.BOOKS_BUCKET.head(`data/${bookId}/chapters.json`);
  if (!bookExists) {
    return createJsonResponse({ error: 'Không tìm thấy truyện' }, 404, origin);
  }

  const paragraphIndex = Number(payload?.paragraphIndex);
  const id = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const report = {
    id,
    bookId,
    chapter,
    type,
    quote: cleanText(payload?.quote, 600),
    suggestion: cleanText(payload?.suggestion, 600),
    note: cleanText(payload?.note, 1000),
    paragraphIndex: Number.isInteger(paragraphIndex) && paragraphIndex >= 0 ? paragraphIndex : null,
    createdAt: new Date().toISOString()
  };

  if (!report.quote && !report.note) {
    return createJsonResponse({ error: 'Hãy chọn đoạn văn bản hoặc mô tả vấn đề' }, 400, origin);
  }
  if (type === 'other' && !report.note) {
    return createJsonResponse({ error: 'Hãy mô tả vấn đề bạn gặp' }, 400, origin);
  }

  await env.BOOKS_BUCKET.put(`_reports/${bookId}/${chapter}/${id}.json`, JSON.stringify(report), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' }
  });

  return createJsonResponse({ success: true, id }, 201, origin);
}

async function listReports(env, url, origin) {
  const bookId = url.searchParams.get('book') || '';
  const chapter = url.searchParams.get('chapter') || '';
  let prefix = '_reports/';

  if (bookId) {
    if (!BOOK_ID_PATTERN.test(bookId)) {
      return createJsonResponse({ error: 'Mã truyện không hợp lệ' }, 400, origin);
    }
    prefix += `${bookId}/`;
    if (chapter) {
      if (!/^\d{1,6}$/.test(chapter)) {
        return createJsonResponse({ error: 'Số chương không hợp lệ' }, 400, origin);
      }
      prefix += `${chapter}/`;
    }
  }

  const keys = [];
  let cursor;
  do {
    const page = await env.BOOKS_BUCKET.list({ prefix, cursor, limit: 1000 });
    keys.push(...page.objects.map(object => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  // Đếm số báo cáo theo từng "Truyện/Chương"
  const counts = {};
  keys.forEach(key => {
    const [, book, chap] = key.split('/');
    const group = `${book}/${chap}`;
    counts[group] = (counts[group] || 0) + 1;
  });

  // chỉ đọc chi tiết 200 báo cáo mới nhất
  const newestKeys = keys
    .sort((a, b) => b.split('/').pop().localeCompare(a.split('/').pop()))
    .slice(0, MAX_REPORT_LISTED);

  const reports = (await Promise.all(newestKeys.map(async key => {
    const object = await env.BOOKS_BUCKET.get(key);
    if (!object) return null;
    try {
      return { ...(await object.json()), key };
    } catch {
      return null;
    }
  }))).filter(Boolean);

  const response = createJsonResponse({ total: keys.length, counts, reports }, 200, origin);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

async function deleteReport(env, url, origin) {
  const key = url.searchParams.get('key') || '';
  if (!REPORT_KEY_PATTERN.test(key)) {
    return createJsonResponse({ error: 'Mã báo cáo không hợp lệ' }, 400, origin);
  }
  await env.BOOKS_BUCKET.delete(key);
  return createJsonResponse({ success: true }, 200, origin);
}

async function handleReportsRequest(request, env, url, origin) {
  if (request.method === 'POST') {
    return createReport(request, env, origin);
  }

  // Xem và xóa báo cáo thì bắt buộc có ADMIN_TOKEN
  if (!hasAdminAccess(request, env)) {
    return createJsonResponse({ error: 'Không có quyền xem báo cáo' }, 401, origin);
  }

  if (request.method === 'GET') return listReports(env, url, origin);
  if (request.method === 'DELETE') return deleteReport(env, url, origin);

  return createJsonResponse({ error: 'Phương thức không được hỗ trợ' }, 405, origin);
}

function getContentType(key) {
  const extension = key
    .split('.')
    .pop()
    ?.toLowerCase();

  const contentTypes = {
    json: 'application/json; charset=utf-8',
    txt: 'text/plain; charset=utf-8',
    webp: 'image/webp',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    svg: 'image/svg+xml'
  };

  return contentTypes[extension] ||
    'application/octet-stream';
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: createCorsHeaders(origin)
      });
    }

    if (!['GET', 'HEAD', 'PUT', 'POST', 'DELETE'].includes(request.method)) {
      return createJsonResponse({ error: 'Phương thức không được hỗ trợ' }, 405, origin);
    }

    if (url.pathname === '/' && request.method !== 'PUT') {
      return createJsonResponse(
        {
          service: 'webdocsach-data-api',
          status: 'ok',
          bucketConnected: Boolean(env.BOOKS_BUCKET)
        },
        200,
        origin
      );
    }

    if (url.pathname === '/reports') {
      try {
        return await handleReportsRequest(request, env, url, origin);
      } catch (error) {
        console.error(error);
        return createJsonResponse({ error: 'Không thể xử lý báo cáo' }, 500, origin);
      }
    }

    if (request.method === 'POST' || request.method === 'DELETE') {
      return createJsonResponse({ error: 'Phương thức không được hỗ trợ' }, 405, origin);
    }

    if (url.pathname === '/sync') {
      try {
        return await handleSyncRequest(request, env, origin);
      } catch (error) {
        console.error(error);
        return createJsonResponse({ error: 'Không thể đồng bộ dữ liệu' }, 500, origin);
      }
    }

    let key;

    try {
      key = decodeURIComponent(
        url.pathname.replace(/^\/+/, '')
      );
    } catch {
      return createJsonResponse(
        {
          error: 'Đường dẫn không hợp lệ'
        },
        400,
        origin
      );
    }

    if (key.startsWith('_sync/') || key.startsWith('_reports/')) {
      return createJsonResponse({ error: 'Không tìm thấy dữ liệu' }, 404, origin);
    }

    if (request.method === 'PUT') {
      if (!hasAdminAccess(request, env)) {
        return createJsonResponse({
          error: 'Không có quyền tải dữ liệu'
        }, 401, origin);
      }

      if (!isSafeObjectKey(key)) {
        return createJsonResponse({
          error: 'Đường dẫn hoặc loại file không hợp lệ'
        }, 400, origin);
      }

      const contentLength = Number(request.headers.get('Content-Length') || 0);

      if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_SIZE) {
        return createJsonResponse({
          error: 'File vượt quá giới hạn 20MB'
        }, 413, origin);
      }

      try {
        const uploadedObject = await env.BOOKS_BUCKET.put(key, request.body, {
          httpMetadata: {
            contentType: getContentType(key),
            cacheControl: 'public, max-age=300'
          }
        });

        return createJsonResponse({
          success: true,
          key,
          size: uploadedObject?.size || contentLength
        }, 201, origin);
      } catch (error) {
        console.error(error);

        return createJsonResponse({
          error: 'Không thể tải file lên R2'
        }, 500, origin);
      }
    }

    try {
      const object =
        request.method === 'HEAD'
          ? await env.BOOKS_BUCKET.head(key)
          : await env.BOOKS_BUCKET.get(key);

      if (!object) {
        return createJsonResponse(
          {
            error: 'Không tìm thấy dữ liệu',
            key
          },
          404,
          origin
        );
      }

      const headers = createCorsHeaders(origin);

      object.writeHttpMetadata(headers);

      headers.set('ETag', object.httpEtag);
      headers.set(
        'Content-Type',
        headers.get('Content-Type') ||
          getContentType(key)
      );
      const cacheControl =
      key.toLowerCase().endsWith('.json')
      ? 'no-store'
      : 'public, max-age=3600';

      headers.set(
        'Cache-Control',
        cacheControl
      );
      headers.set(
        'X-Content-Type-Options',
        'nosniff'
      );

      return new Response(
        request.method === 'HEAD'
          ? null
          : object.body,
        {
          status: 200,
          headers
        }
      );
    } catch (error) {
      console.error(error);

      return createJsonResponse(
        {
          error: 'Không thể đọc dữ liệu từ R2'
        },
        500,
        origin
      );
    }
  }
};
