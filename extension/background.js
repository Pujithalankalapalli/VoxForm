/**
 * VoxForm Background Service Worker
 *
 * Acts as a fetch proxy for content scripts.
 * Content scripts on HTTPS pages cannot fetch http://localhost directly
 * (mixed content block). Background service workers CAN, so we route
 * all backend requests through here via chrome.runtime.sendMessage.
 *
 * Message format in:
 *   { type: "VOXFORM_FETCH", url, method, headers, body }
 *
 * Message format out:
 *   { ok: true, status, data }   — on success
 *   { ok: false, error }         — on failure
 */

console.log('VoxForm background service worker loaded');

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type !== 'VOXFORM_FETCH') return false;

  const { url, method = 'GET', headers = {}, body = null } = message;

  console.log(`[VoxForm BG] Proxying ${method} ${url}`);

  const init = { method, headers };
  if (body) init.body = body;

  fetch(url, init)
    .then(async (resp) => {
      const contentType = resp.headers.get('content-type') || '';
      let data;
      if (contentType.includes('application/json')) {
        data = await resp.json();
      } else {
        data = await resp.text();
      }
      sendResponse({ ok: resp.ok, status: resp.status, data });
    })
    .catch((err) => {
      console.error('[VoxForm BG] Fetch error:', err);
      sendResponse({ ok: false, error: err.message });
    });

  return true; // keep message channel open for async response
});
