/**
 * VoxForm Content Script – AI-driven form detection + single-session voice UI.
 *
 * Flow:
 *  1. Build a structured DOM snapshot of all candidate form elements
 *  2. Send snapshot to /api/analyze-form (Groq LLM – Role 1)
 *  3. Receive field schema back
 *  4. Inject ONE floating mic button
 *  5. On click → hand off to VoxFormSession (voice.js) for the full session
 */

const BACKEND = 'http://127.0.0.1:8000';

// ---------------------------------------------------------------------------
// Proxy fetch through background service worker to bypass mixed-content block
// ---------------------------------------------------------------------------

function bgFetch(url, options = {}) {
  return new Promise((resolve, reject) => {
    // Guard against stale extension context (happens after extension reload)
    if (!chrome.runtime?.id) {
      reject(new Error('Extension was reloaded — please refresh this page.'));
      return;
    }
    chrome.runtime.sendMessage(
      {
        type: 'VOXFORM_FETCH',
        url,
        method: options.method || 'GET',
        headers: options.headers || {},
        body: options.body || null,
      },
      (response) => {
        if (chrome.runtime.lastError) {
          const msg = chrome.runtime.lastError.message || '';
          // Extension context invalidated — surface a clear message
          if (msg.includes('Extension context invalidated') || msg.includes('Could not establish connection')) {
            reject(new Error('Extension context invalidated — please refresh this page.'));
          } else {
            reject(new Error(msg));
          }
          return;
        }
        if (!response) {
          reject(new Error('No response from background worker'));
          return;
        }
        if (!response.ok) {
          reject(new Error(`HTTP ${response.status}: ${JSON.stringify(response.data)}`));
          return;
        }
        resolve(response.data);
      }
    );
  });
}

// ---------------------------------------------------------------------------
// DOM Snapshot Builder
// ---------------------------------------------------------------------------

const CANDIDATE_SELECTORS = [
  'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"]):not([type="file"])',
  'textarea',
  'select',
];

// Excluded roles/types that aren't user-fillable
const EXCLUDED_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'file', 'search']);

function isVisible(el) {
  const style = window.getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null;
}

function extractLabel(el) {
  // 1. label[for] by id
  if (el.id) {
    const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (lbl && lbl.textContent.trim()) return lbl.textContent.trim();
  }
  // 2. aria-labelledby
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    // aria-labelledby can be space-separated list of ids
    const ids = labelledBy.trim().split(/\s+/);
    const parts = ids.map(id => {
      const lbl = document.getElementById(id);
      return lbl ? lbl.textContent.trim() : '';
    }).filter(Boolean);
    if (parts.length) return parts.join(' ');
  }
  // 3. aria-label
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();
  // 4. placeholder
  if (el.placeholder && el.placeholder.trim()) return el.placeholder.trim();
  // 5. Walk up DOM looking for question text — Google Forms uses heading-like divs
  let node = el.parentElement;
  for (let depth = 0; depth < 6 && node; depth++, node = node.parentElement) {
    if (node.tagName === 'LABEL') {
      const txt = node.textContent.replace(el.value || '', '').trim();
      if (txt && txt.length < 120) return txt;
    }
    // Look for role="heading" or actual heading tags nearby
    const heading = node.querySelector('[role="heading"], h1, h2, h3, h4');
    if (heading && heading.textContent.trim() && heading.textContent.trim().length < 150) {
      return heading.textContent.trim();
    }
    // Preceding sibling LABEL/SPAN/P (not DIV — too broad)
    for (const child of node.childNodes) {
      if (child === el || (child.contains && child.contains(el))) break;
      if (child.nodeType === Node.ELEMENT_NODE && child.tagName === 'LABEL') {
        const txt = child.textContent.trim();
        if (txt && txt.length < 120) return txt;
      }
    }
    const prev = el.previousElementSibling;
    if (prev && ['LABEL', 'SPAN', 'P', 'H1', 'H2', 'H3', 'H4', 'LI', 'DT'].includes(prev.tagName)) {
      const txt = prev.textContent.trim();
      if (txt && txt.length < 80) return txt;
    }
  }
  // 6. name attribute as last resort — only if it looks human-readable
  if (el.name && !/^entry\.\d+$/.test(el.name) && !/^\d+$/.test(el.name)) {
    return el.name.replace(/[_-]/g, ' ');
  }
  return '';
}

function buildSelector(el, depth = 0) {
  // Prefer stable attributes — never build deep nth-of-type paths
  if (el.id) return `#${CSS.escape(el.id)}`;
  const tag = el.tagName.toLowerCase();
  if (el.name) return `${tag}[name="${CSS.escape(el.name)}"]`;
  // Use data attributes if present
  for (const attr of ['data-voxform-idx', 'data-testid', 'data-field', 'data-name', 'data-params']) {
    const val = el.getAttribute(attr);
    if (val) return `${tag}[${attr}="${CSS.escape(val)}"]`;
  }
  // Use class-based selector — more stable than nth-of-type on Google Forms
  if (el.className && typeof el.className === 'string' && el.className.trim()) {
    const classes = el.className.trim().split(/\s+/).slice(0, 3).map(c => `.${CSS.escape(c)}`).join('');
    if (classes) {
      const sel = `${tag}${classes}`;
      // Verify it's unique enough (don't use if it matches too many elements)
      try {
        if (document.querySelectorAll(sel).length === 1) return sel;
      } catch (e) { /* invalid selector, fall through */ }
    }
  }
  // Limit recursion — deep nth-of-type selectors break querySelector when truncated
  if (depth >= 2) {
    const cls = el.className && typeof el.className === 'string'
      ? el.className.trim().split(/\s+/).slice(0, 2).map(c => `.${CSS.escape(c)}`).join('')
      : '';
    return cls ? `${tag}${cls}` : tag;
  }
  // nth-child fallback (only for shallow depths)
  const parent = el.parentElement;
  if (parent) {
    const siblings = Array.from(parent.children).filter(c => c.tagName === el.tagName);
    const idx = siblings.indexOf(el) + 1;
    const parentSel = buildSelector(parent, depth + 1);
    return `${parentSel} > ${tag}:nth-of-type(${idx})`;
  }
  return tag;
}

function getOptions(el) {
  const tag = el.tagName.toLowerCase();
  if (tag === 'select') {
    return Array.from(el.options)
      .filter(o => o.value !== '' && o.text.trim())
      .map(o => o.text.trim());
  }
  if (el.type === 'radio' || el.type === 'checkbox') {
    const name = el.name;
    if (name) {
      return Array.from(document.querySelectorAll(`input[name="${CSS.escape(name)}"]`))
        .map(r => {
          const lbl = r.id ? document.querySelector(`label[for="${CSS.escape(r.id)}"]`) : null;
          return (lbl ? lbl.textContent.trim() : '') || r.value || '';
        })
        .filter(Boolean);
    }
  }
  return null;
}

function buildDomSnapshot() {
  const seen = new Set();
  const elements = [];

  const allEls = document.querySelectorAll(CANDIDATE_SELECTORS.join(', '));

  for (const el of allEls) {
    // Skip excluded types
    if (EXCLUDED_TYPES.has((el.type || '').toLowerCase())) continue;
    // Skip invisible elements
    if (!isVisible(el)) continue;

    // Stamp a stable index attribute so we always have a fallback selector
    if (!el.dataset.voxformIdx) {
      el.dataset.voxformIdx = String(elements.length);
    }

    const selector = buildSelector(el);
    // Deduplicate radio/checkbox groups by name
    const groupKey = (el.type === 'radio' || el.type === 'checkbox') && el.name
      ? `${el.type}::${el.name}`
      : selector;
    if (seen.has(groupKey)) continue;
    seen.add(groupKey);

    const tag = el.tagName.toLowerCase();
    const entry = {
      tag,
      type: el.type || tag,
      selector,
    };
    if (el.id) entry.id = el.id;
    if (el.name) entry.name = el.name;
    const label = extractLabel(el);
    if (label) entry.label_text = label;
    if (el.placeholder) entry.placeholder = el.placeholder;
    const ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel) entry.aria_label = ariaLabel;
    const opts = getOptions(el);
    if (opts && opts.length) entry.options = opts;

    elements.push(entry);
  }

  // Google Forms: detect custom ARIA radio/checkbox groups
  _detectGoogleFormFields(elements, seen);

  console.log('[VoxForm] buildDomSnapshot found', elements.length, 'elements:', elements);
  console.log('[VoxForm] Field types detected:', elements.map(e => `${e.type} (${e.label_text || 'no label'})`));
  return elements;
}

// ---------------------------------------------------------------------------
// Google Forms ARIA widget detection
// ---------------------------------------------------------------------------

/**
 * Extract text from a Google Forms radio/checkbox option element.
 *
 * Google Forms renders options with jsshadow — the [role="radio"] div itself
 * is empty. The visible label text lives in a sibling <span> or <div> that is
 * a direct child of the SAME parent <li> / wrapper <div>.
 *
 * DOM structure (typical):
 *   <div class="..."> ← option wrapper (parent of role="radio")
 *     <div role="radio" ...></div>   ← empty
 *     <span class="...">Option text</span>  ← text is HERE
 *   </div>
 */
function _extractOptionText(optionEl) {
  // 1. aria-label on the option element itself
  const ariaLabel = optionEl.getAttribute('aria-label');
  if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();

  // 2. data-value attribute
  const dataValue = optionEl.getAttribute('data-value');
  if (dataValue && dataValue.trim()) return dataValue.trim();

  // 3. Direct textContent (works if not shadow DOM)
  const direct = optionEl.textContent.trim();
  if (direct) return direct;

  // 4. Walk up to the option wrapper (parent), then collect text from ALL
  //    sibling elements that are NOT the radio element itself.
  //    This handles the jsshadow pattern where text is in a sibling span.
  const parent = optionEl.parentElement;
  if (parent) {
    // Collect text from all children except the radio element
    let siblingText = '';
    for (const child of parent.children) {
      if (child === optionEl) continue;
      const t = child.textContent.trim();
      if (t && t.length > 0 && t.length < 150) {
        siblingText += (siblingText ? ' ' : '') + t;
      }
    }
    if (siblingText) return siblingText;

    // 5. Parent's full textContent (last resort — may include extra text)
    const parentText = parent.textContent.trim();
    if (parentText && parentText.length > 0 && parentText.length < 150) return parentText;
  }

  // 6. Walk up two levels — Google Forms sometimes nests deeper
  const grandparent = optionEl.parentElement?.parentElement;
  if (grandparent) {
    // Look for a span/div that's a sibling of the option's parent
    const optParent = optionEl.parentElement;
    for (const child of grandparent.children) {
      if (child === optParent) continue;
      const t = child.textContent.trim();
      if (t && t.length > 0 && t.length < 100) return t;
    }
  }

  return '';
}

/**
 * Find the question label for a radiogroup/listbox/group element.
 *
 * Google Forms IDs like "i18" are inside shadow DOM and NOT findable via
 * document.getElementById(). Instead we walk up the DOM to find role="heading".
 */
function _extractGroupLabel(group) {
  // 1. Try aria-labelledby — IDs may be in shadow DOM, use querySelector fallback
  const labelledBy = group.getAttribute('aria-labelledby');
  if (labelledBy) {
    const ids = labelledBy.trim().split(/\s+/);
    const parts = ids.map(id => {
      // Try getElementById first, then attribute selector (shadow DOM workaround)
      const el = document.getElementById(id) || document.querySelector(`[id="${id}"]`);
      return el ? el.textContent.trim() : '';
    }).filter(Boolean);
    if (parts.length) return parts.join(' ');
  }

  // 2. Walk up DOM looking for role="heading" — Google Forms question title
  let node = group.parentElement;
  for (let d = 0; d < 8 && node; d++, node = node.parentElement) {
    // Direct role="heading" child
    const heading = node.querySelector('[role="heading"]');
    if (heading && heading !== group && heading.textContent.trim()) {
      return heading.textContent.trim();
    }
    // data-params marks a Google Forms question container
    if (node.dataset && node.dataset.params) {
      const h = node.querySelector('[role="heading"], h1, h2, h3, h4');
      if (h && h.textContent.trim()) return h.textContent.trim();
    }
    // jsname="WXJpc" is the Google Forms question title container
    if (node.getAttribute && node.getAttribute('jsname') === 'WXJpc') {
      const t = node.textContent.trim();
      if (t) return t;
    }
  }

  // 3. aria-label on the group itself
  const ariaLabel = group.getAttribute('aria-label');
  if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();

  return '';
}

function _detectGoogleFormFields(elements, seen) {
  const groups = document.querySelectorAll('[role="radiogroup"], [role="listbox"], [role="group"]');
  console.log(`[VoxForm] _detectGoogleFormFields: found ${groups.length} ARIA groups`);

  for (const group of groups) {
    if (!isVisible(group)) continue;

    const role = group.getAttribute('role');
    const optionEls = group.querySelectorAll('[role="radio"], [role="option"], [role="menuitemradio"], [role="checkbox"]');
    if (!optionEls.length) continue;

    const firstOptRole = optionEls[0].getAttribute('role');
    let type = 'radio';
    if (role === 'listbox') type = 'select';
    else if (firstOptRole === 'checkbox') type = 'checkbox';

    // Extract option texts using robust multi-strategy approach
    const options = Array.from(optionEls).map((o, idx) => {
      const text = _extractOptionText(o);
      console.log(`[VoxForm] Option ${idx + 1}: "${text}"`);
      return text;
    }).filter(t => t && t.length > 0 && t.length < 150);

    console.log(`[VoxForm] Group options (${options.length}):`, options);
    if (!options.length) {
      console.log(`[VoxForm] ❌ No options extracted for group, skipping`);
      continue;
    }

    const label = _extractGroupLabel(group);
    console.log(`[VoxForm] Group label: "${label}"`);
    if (!label) {
      console.log(`[VoxForm] ❌ No label found for group, skipping`);
      continue;
    }

    const groupKey = `gform::${label}`;
    if (seen.has(groupKey)) continue;
    seen.add(groupKey);

    // Build a stable selector for this group
    let selector = '';
    const labelledBy = group.getAttribute('aria-labelledby');
    if (labelledBy) {
      // Use the raw attribute value — CSS.escape would double-escape spaces
      selector = `[aria-labelledby="${labelledBy}"]`;
    } else if (group.id) {
      selector = `#${CSS.escape(group.id)}`;
    } else {
      if (!group.dataset.voxformIdx) group.dataset.voxformIdx = String(elements.length);
      selector = `[data-voxform-idx="${group.dataset.voxformIdx}"]`;
    }

    console.log(`[VoxForm] ✅ Adding field: type="${type}", label="${label}", options=${JSON.stringify(options)}`);
    elements.push({ tag: 'div', type, selector, label_text: label, options, _gform: true });
  }
}

// ---------------------------------------------------------------------------
// Floating Mic Button
// ---------------------------------------------------------------------------

function injectFloatingMicButton() {
  if (document.getElementById('voxform-fab')) return;

  // Container for both buttons
  const container = document.createElement('div');
  container.id = 'voxform-fab-container';
  container.style.cssText = [
    'position:fixed',
    'bottom:24px',
    'right:24px',
    'z-index:2147483647',
    'display:flex',
    'flex-direction:column',
    'gap:10px',
    'align-items:center',
  ].join(';');

  const btnStyle = [
    'width:56px',
    'height:56px',
    'border-radius:50%',
    'border:none',
    'color:#fff',
    'font-size:22px',
    'cursor:pointer',
    'box-shadow:0 4px 14px rgba(0,0,0,0.3)',
    'display:flex',
    'align-items:center',
    'justify-content:center',
    'transition:background 0.2s',
  ].join(';');

  // ⚡ Bulk mode button (say everything at once)
  const bulkBtn = document.createElement('button');
  bulkBtn.id = 'voxform-bulk-btn';
  bulkBtn.type = 'button';
  bulkBtn.setAttribute('aria-label', 'VoxForm bulk voice fill');
  bulkBtn.setAttribute('title', 'Say all answers at once');
  bulkBtn.textContent = '⚡';
  bulkBtn.style.cssText = btnStyle + ';background:#059669';
  bulkBtn.addEventListener('mouseenter', () => { bulkBtn.style.background = '#047857'; });
  bulkBtn.addEventListener('mouseleave', () => { bulkBtn.style.background = '#059669'; });

  // 🎤 Field-by-field button (original mode)
  const btn = document.createElement('button');
  btn.id = 'voxform-fab';
  btn.type = 'button';
  btn.setAttribute('aria-label', 'Start VoxForm voice session');
  btn.setAttribute('title', 'Fill form field by field');
  btn.textContent = '🎤';
  btn.style.cssText = btnStyle + ';background:#4f46e5';
  btn.addEventListener('mouseenter', () => { btn.style.background = '#4338ca'; });
  btn.addEventListener('mouseleave', () => { btn.style.background = '#4f46e5'; });

  container.appendChild(bulkBtn);
  container.appendChild(btn);
  document.body.appendChild(container);
  return { btn, bulkBtn };
}

// ---------------------------------------------------------------------------
// Status overlay
// ---------------------------------------------------------------------------

function getOrCreateOverlay() {
  let overlay = document.getElementById('voxform-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'voxform-overlay';
    overlay.style.cssText = [
      'position:fixed',
      'bottom:90px',
      'right:24px',
      'z-index:2147483646',
      'background:rgba(15,15,15,0.88)',
      'color:#fff',
      'padding:10px 16px',
      'border-radius:10px',
      'font-size:14px',
      'font-family:system-ui,sans-serif',
      'max-width:320px',
      'line-height:1.5',
      'display:none',
      'pointer-events:none',
    ].join(';');
    document.body.appendChild(overlay);
  }
  return overlay;
}

function showStatus(msg) {
  const overlay = getOrCreateOverlay();
  overlay.textContent = msg;
  overlay.style.display = 'block';
}

function hideStatus() {
  const overlay = getOrCreateOverlay();
  overlay.style.display = 'none';
}

// ---------------------------------------------------------------------------
// Safe querySelector — never throws on invalid selectors
// ---------------------------------------------------------------------------

function safeQuerySelector(selector) {
  if (!selector) return null;
  try {
    return document.querySelector(selector);
  } catch (e) {
    console.warn(`[VoxForm] Invalid selector: "${selector}"`, e.message);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Highlight active field
// ---------------------------------------------------------------------------

function highlightField(selector) {
  const prev = document.querySelector('[data-voxform-active]');
  if (prev) {
    prev.style.outline = prev.dataset.voxformPrevOutline || '';
    delete prev.dataset.voxformActive;
    delete prev.dataset.voxformPrevOutline;
  }
  if (!selector) return;
  const el = safeQuerySelector(selector);
  if (el) {
    el.dataset.voxformActive = '1';
    el.dataset.voxformPrevOutline = el.style.outline || '';
    el.style.outline = '3px solid #4f46e5';
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

(async function init() {
  const snapshot = buildDomSnapshot();
  console.log('VoxForm detected fields:', snapshot);

  if (snapshot.length === 0) {
    console.debug('[VoxForm] No fields at load time — injecting button anyway for dynamic forms.');
  }

  const buttons = injectFloatingMicButton();
  if (!buttons) return;
  const { btn: fab, bulkBtn } = buttons;

  // Shared: analyze form and return fields
  async function getFields() {
    const currentSnapshot = buildDomSnapshot();
    if (currentSnapshot.length === 0) {
      showStatus('❌ No form fields found on this page.');
      setTimeout(hideStatus, 4000);
      return null;
    }
    try {
      const data = await bgFetch(`${BACKEND}/api/analyze-form`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ elements: currentSnapshot }),
      });
      console.log('[VoxForm] analyze-form response:', data);
      console.log('[VoxForm] AI field schema:', data.fields);
      return data.fields || null;
    } catch (err) {
      console.error('[VoxForm] analyze-form failed:', err);
      const isContextError = err.message && (
        err.message.includes('Extension context invalidated') ||
        err.message.includes('reloaded')
      );
      showStatus(isContextError
        ? '❌ Extension was reloaded. Please refresh this page (F5) and try again.'
        : `❌ Backend error: ${err.message}`);
      setTimeout(hideStatus, 8000);
      return null;
    }
  }

  // ⚡ Bulk button — say everything at once
  bulkBtn.addEventListener('click', async () => {
    if (window.VoxFormSession && window.VoxFormSession.isActive()) return;

    bulkBtn.textContent = '⏳';
    bulkBtn.style.background = '#6b7280';
    showStatus('Analyzing form…');

    const fields = await getFields();
    if (!fields || fields.length === 0) {
      showStatus('❌ No form fields identified by AI.');
      bulkBtn.textContent = '⚡';
      bulkBtn.style.background = '#059669';
      setTimeout(hideStatus, 4000);
      return;
    }

    if (window.VoxFormSession) {
      window.VoxFormSession.startBulk(fields, bulkBtn, { showStatus, hideStatus, highlightField, BACKEND });
    }
  });

  // 🎤 Field-by-field button — original mode
  fab.addEventListener('click', async () => {
    if (window.VoxFormSession && window.VoxFormSession.isActive()) return;

    fab.textContent = '⏳';
    fab.style.background = '#6b7280';
    showStatus('Analyzing form with AI…');

    const fields = await getFields();
    if (!fields || fields.length === 0) {
      showStatus('❌ No form fields identified by AI.');
      fab.textContent = '🎤';
      fab.style.background = '#4f46e5';
      setTimeout(hideStatus, 4000);
      return;
    }

    if (window.VoxFormSession) {
      window.VoxFormSession.start(fields, fab, { showStatus, hideStatus, highlightField, BACKEND });
    }
  });
})();
