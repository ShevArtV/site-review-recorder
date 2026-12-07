/* Site Review Recorder — chunked uploader. Exposes window.ReviewRecorderUpload. */
(function () {
  'use strict';

  async function post(endpoint, fields, retries) {
    for (let attempt = 0; ; attempt++) {
      const body = new FormData();
      Object.keys(fields).forEach((name) => body.append(name, fields[name]));
      let res;
      try {
        res = await fetch(endpoint, { method: 'POST', body, credentials: 'same-origin' });
      } catch (e) {
        if (attempt < retries) { await new Promise((r) => setTimeout(r, 1000 * (attempt + 1))); continue; }
        throw new Error('Нет связи с сервером');
      }
      let data = null;
      try { data = await res.json(); } catch (e) { /* not JSON */ }
      if (res.ok && data && data.ok) return data;
      if (res.status >= 500 && attempt < retries) { await new Promise((r) => setTimeout(r, 1000 * (attempt + 1))); continue; }
      const err = new Error((data && data.error) || 'HTTP ' + res.status);
      err.status = res.status;
      throw err;
    }
  }

  /**
   * Uploads a Blob in chunks.
   * meta: {source, page, pages, comment, duration, name}; onProgress(0..1).
   */
  window.ReviewRecorderUpload = async function (endpoint, key, blob, meta, onProgress) {
    const init = await post(endpoint, {
      action: 'init', key,
      size: blob.size,
      mime: blob.type || 'video/webm',
      source: meta.source || 'screen',
      page: meta.page || '',
      pages: JSON.stringify(meta.pages || []),
      comment: meta.comment || '',
      duration: Math.round(meta.duration || 0),
      name: meta.name || '',
    }, 2);
    const size = init.chunk_bytes;
    const total = Math.max(1, Math.ceil(blob.size / size));
    for (let i = 0; i < total; i++) {
      const part = blob.slice(i * size, (i + 1) * size);
      await post(endpoint, { action: 'chunk', key, id: init.id, index: i, file: part }, 3);
      if (onProgress) onProgress((i + 1) / total);
    }
    return post(endpoint, { action: 'finish', key, id: init.id, chunks: total }, 2);
  };
})();
