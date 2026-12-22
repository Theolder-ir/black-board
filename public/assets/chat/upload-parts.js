(() => {
  'use strict';
  const chunk = 256 * 1024;
  const encode = blob => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(Error('بخش فایل خوانده نشد'));
    reader.readAsDataURL(blob);
  });

  async function stage(blob, scope, token, onProgress, canceled) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    for (let offset = 0; offset < blob.size;) {
      if (canceled?.()) throw Error('ارسال لغو شد');
      const bytes = await encode(blob.slice(offset, offset + chunk));
      if (canceled?.()) throw Error('ارسال لغو شد');
      const r = await fetch('/api/upload-parts', { method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, scope, total: blob.size, offset, bytes }) });
      const data = await r.json().catch(() => null);
      if (!r.ok || !data?.success || data.next !== Math.min(offset + chunk, blob.size)) throw Error(data?.error || 'ارسال بخش فایل ناموفق بود');
      offset = data.next;
      onProgress?.(Math.round(offset * 100 / blob.size));
    }
    return id;
  }
  window.BBUploadParts = { stage };
})();
