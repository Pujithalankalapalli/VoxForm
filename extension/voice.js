/**
 * VoxForm Voice Session
 *
 * Manages a full-form voice session:
 *  - Speaks each question via Web Speech API (TTS) with mic muted
 *  - Records user answer via MediaRecorder
 *  - Sends audio to /api/voice-input (Whisper + Groq entity mapping)
 *  - Autofills the field (text, select, radio, checkbox)
 *  - Retries up to 3 times per field before moving on
 *  - Works on Google Forms, HTML forms, registration forms
 */

const SESSION_FORM_ID = 'voxform-session';

const state = {
  active: false,
  fields: [],
  currentIndex: 0,
  filledValues: {},
  transcriptHistory: [],
  fab: null,
  ui: null,
  stream: null,
};

function getClarificationPrompt(payload, fallbackFieldLabel) {
  const direct = payload && payload.clarification_prompt ? String(payload.clarification_prompt) : '';
  if (direct) return direct;
  const map = payload && typeof payload === 'object' ? (payload.clarification_messages || {}) : {};
  const first = Object.values(map || {}).find(Boolean);
  if (first) return String(first);
  if (payload && payload.validation_error) return String(payload.validation_error);
  if (fallbackFieldLabel) return `Please repeat your answer for ${fallbackFieldLabel}.`;
  return "I didn't catch that. Please try again.";
}

// ---------------------------------------------------------------------------
// TTS helper — mic is muted by caller before invoking
// ---------------------------------------------------------------------------

function speak(text) {
  return new Promise((resolve) => {
    if (!window.speechSynthesis) { resolve(); return; }
    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance(text);
    utt.rate = 1.0;
    let resolved = false;
    const done = () => { if (!resolved) { resolved = true; resolve(); } };
    utt.onend = done;
    utt.onerror = done;
    const wordCount = text.split(/\s+/).length;
    setTimeout(done, Math.min(wordCount * 120 + 1000, 15000));
    window.speechSynthesis.speak(utt);
  });
}

// Mute/unmute the mic track to prevent recording TTS output
function setMicMuted(muted) {
  if (state.stream) {
    state.stream.getAudioTracks().forEach(t => { t.enabled = !muted; });
  }
}

// Speak with mic muted, then unmute after 800ms gap
async function sayAndUnmute(text) {
  setMicMuted(true);
  await speak(text);
  await new Promise(r => setTimeout(r, 800));
  setMicMuted(false);
}

// ---------------------------------------------------------------------------
// Safe DOM query helpers
// ---------------------------------------------------------------------------

function safeQS(selector) {
  if (!selector) return null;
  try { return document.querySelector(selector); } catch (e) {
    console.warn(`[VoxForm] Invalid selector: "${selector}"`); return null;
  }
}

function safeQSA(selector) {
  if (!selector) return [];
  try { return Array.from(document.querySelectorAll(selector)); } catch (e) {
    console.warn(`[VoxForm] Invalid selector: "${selector}"`); return [];
  }
}

// ---------------------------------------------------------------------------
// Visibility helper
// ---------------------------------------------------------------------------

function isVisible(el) {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  const style = window.getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
}

// ---------------------------------------------------------------------------
// Field autofill
// ---------------------------------------------------------------------------

async function autofillField(field, value) {
  const { selector, type } = field;
  console.log(`[VoxForm] autofillField: type="${type}", selector="${selector}", value="${value}"`);

  if (type === 'radio') {
    const el = safeQS(selector);
    const radioName = el?.name || selector.match(/\[name="([^"]+)"\]/)?.[1];
    if (radioName) {
      const group = safeQSA(`input[type="radio"][name="${CSS.escape(radioName)}"]`);
      const lowerVal = value.toLowerCase().trim();
      // Pass 1: exact match
      for (const r of group) {
        const lbl = r.id ? safeQS(`label[for="${CSS.escape(r.id)}"]`) : null;
        const labelText = (lbl ? lbl.textContent.trim() : r.value).toLowerCase();
        if (labelText === lowerVal) {
          r.checked = true;
          r.dispatchEvent(new Event('change', { bubbles: true }));
          r.dispatchEvent(new Event('click', { bubbles: true }));
          console.log(`[VoxForm] ✅ Radio exact match: "${labelText}"`);
          return;
        }
      }
      // Pass 2: word-boundary startsWith (avoids "male" matching "female")
      for (const r of group) {
        const lbl = r.id ? safeQS(`label[for="${CSS.escape(r.id)}"]`) : null;
        const labelText = (lbl ? lbl.textContent.trim() : r.value).toLowerCase();
        if (labelText.startsWith(lowerVal) || lowerVal.startsWith(labelText)) {
          r.checked = true;
          r.dispatchEvent(new Event('change', { bubbles: true }));
          r.dispatchEvent(new Event('click', { bubbles: true }));
          console.log(`[VoxForm] ✅ Radio prefix match: "${labelText}"`);
          return;
        }
      }
    }
    _fillCustomChoice(selector, value, field.options);
    return;
  }

  if (type === 'checkbox') {
    const nameAttr = selector.match(/\[name="([^"]+)"\]/)?.[1];
    const group = nameAttr
      ? safeQSA(`input[type="checkbox"][name="${CSS.escape(nameAttr)}"]`)
      : safeQSA(selector);
    const selected = value.toLowerCase().split(/[,;]\s*/);
    let filled = 0;
    for (const cb of group) {
      const lbl = cb.id ? safeQS(`label[for="${CSS.escape(cb.id)}"]`) : null;
      const labelText = (lbl ? lbl.textContent : cb.value).toLowerCase().trim();
      const shouldCheck = selected.some(s => labelText === s.trim() || labelText.includes(s.trim()) || s.trim().includes(labelText));
      if (cb.checked !== shouldCheck) {
        cb.checked = shouldCheck;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
        if (shouldCheck) filled++;
      }
    }
    if (!filled) _fillCustomChoice(selector, value, field.options);
    return;
  }

  if (type === 'select' || type === 'dropdown') {
    const el = safeQS(selector);
    // Native <select>
    if (el && el.tagName === 'SELECT') {
      const lowerVal = value.toLowerCase();
      // Pass 1: exact match
      for (const opt of el.options) {
        if (opt.text.toLowerCase().trim() === lowerVal) {
          el.value = opt.value;
          el.dispatchEvent(new Event('change', { bubbles: true }));
          el.dispatchEvent(new Event('input', { bubbles: true }));
          console.log(`[VoxForm] ✅ Select exact match: "${opt.text}"`);
          return;
        }
      }
      // Pass 2: substring match
      for (const opt of el.options) {
        if (opt.text.toLowerCase().includes(lowerVal) || lowerVal.includes(opt.text.toLowerCase().trim())) {
          el.value = opt.value;
          el.dispatchEvent(new Event('change', { bubbles: true }));
          el.dispatchEvent(new Event('input', { bubbles: true }));
          console.log(`[VoxForm] ✅ Select fuzzy match: "${opt.text}"`);
          return;
        }
      }
    }
    // Google Forms / ARIA listbox — open it first, then click the option
    if (el) {
      // Click to open the dropdown
      el.click();
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await new Promise(r => setTimeout(r, 300));
    }
    // Now look for visible option elements
    const lowerVal = value.toLowerCase().trim();
    const optionCandidates = document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], li[data-value]');
    for (const opt of optionCandidates) {
      if (!isVisible(opt)) continue;
      const text = opt.textContent.trim().toLowerCase();
      if (text === lowerVal || text.includes(lowerVal) || lowerVal.includes(text)) {
        opt.click();
        opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        opt.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        console.log(`[VoxForm] ✅ ARIA option clicked: "${opt.textContent.trim()}"`);
        return;
      }
    }
    _fillCustomChoice(selector, value, field.options);
    return;
  }

  // text / email / number / date / textarea
  const el = safeQS(selector);
  if (el) {
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (nativeSetter) nativeSetter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    el.focus();
    console.log(`[VoxForm] ✅ Text filled: "${value}" → ${selector}`);
  } else {
    console.warn(`[VoxForm] Element not found: ${selector}`);
  }
}

function _fillCustomChoice(selector, value, options) {
  const lowerVal = value.toLowerCase().trim();

  function bestMatch(candidates) {
    let best = null, bestScore = -1;
    for (const el of candidates) {
      // Visibility check — skip only if truly hidden (display:none / visibility:hidden)
      // Don't reject zero-size elements — Google Forms radio buttons are zero-size
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;

      // Get the LABEL text for this specific option — NOT the full container text.
      // Google Forms: [role="radio"] div contains a span with the option label.
      // We want only the direct text of this option, not the whole question block.
      let text = '';

      // Try: direct text nodes only (no deep children that include question text)
      const directText = Array.from(el.childNodes)
        .filter(n => n.nodeType === Node.TEXT_NODE)
        .map(n => n.textContent.trim())
        .join(' ').trim();
      if (directText) {
        text = directText.toLowerCase();
      } else {
        // Try first child span/div (Google Forms option label is in a child span)
        const firstChild = el.querySelector('span, div');
        if (firstChild) {
          // Use only the first child's text, not deeply nested text
          const childDirect = Array.from(firstChild.childNodes)
            .filter(n => n.nodeType === Node.TEXT_NODE)
            .map(n => n.textContent.trim())
            .join(' ').trim();
          text = (childDirect || firstChild.textContent.trim()).toLowerCase();
        }
      }

      // Fallback: full textContent but only if it's short (single option, not a container)
      if (!text) {
        const full = el.textContent.trim().toLowerCase();
        if (full.length < 60) text = full; // long text = container, skip
      }

      // Also check parent for cases where the clickable div has no text itself
      if (!text && el.parentElement) {
        const parentText = el.parentElement.textContent.trim().toLowerCase();
        if (parentText.length < 60) text = parentText;
      }

      if (!text) continue;

      let score = 0;
      if (text === lowerVal) score = 5;
      else if (text.startsWith(lowerVal) && !lowerVal.startsWith(text)) score = 4;
      else if (lowerVal.startsWith(text) && !text.startsWith(lowerVal)) score = 3;
      else if (text.includes(lowerVal) && !lowerVal.includes(text)) score = 2;
      else {
        const aWords = new Set(lowerVal.split(/\s+/));
        const overlap = text.split(/\s+/).filter(w => aWords.has(w)).length;
        if (overlap > 0) score = overlap;
      }
      if (score > bestScore) { bestScore = score; best = el; }
    }
    return bestScore > 0 ? best : null;
  }

  function clickBest(candidates) {
    const el = bestMatch(candidates);
    if (!el) return false;
    el.click();
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    console.log(`[VoxForm] ✅ ARIA choice clicked: "${el.textContent.trim() || el.parentElement?.textContent.trim()}"`);
    return true;
  }

  const anchor = safeQS(selector);
  if (anchor) {
    // 1. Search inside the anchor element itself — handles the case where the
    //    selector IS the radiogroup container (Google Forms: [aria-labelledby="..."])
    const inside = anchor.querySelectorAll('[role="radio"],[role="option"],[role="menuitemradio"],[role="checkbox"]');
    if (inside.length > 0) {
      if (clickBest(inside)) return true;
    }

    // 1b. Google Forms also uses [data-value] spans as the clickable label inside each option
    const dataValueItems = anchor.querySelectorAll('[data-value]');
    if (dataValueItems.length > 0) {
      if (clickBest(dataValueItems)) return true;
    }

    // 2. Walk up to find the containing radiogroup/listbox and search within it
    const grp = anchor.closest('[role="radiogroup"],[role="listbox"],[role="group"]');
    if (grp && grp !== anchor) {
      const grpOptions = grp.querySelectorAll('[role="radio"],[role="option"],[role="menuitemradio"],[role="checkbox"]');
      if (clickBest(grpOptions)) return true;
    }

    // 3. Walk up — find the SMALLEST ancestor that contains radio children
    // Stop at the first one found (don't keep walking — avoids cross-question contamination)
    let node = anchor.parentElement;
    for (let d = 0; d < 15 && node; d++, node = node.parentElement) {
      const radios = node.querySelectorAll('[role="radio"],[role="option"],[role="menuitemradio"],[role="checkbox"]');
      if (radios.length >= 2) {
        if (clickBest(radios)) return true;
        break; // stop at smallest container — don't walk further up
      }
    }
  }

  // 4. Last resort: global search — but ONLY if we have no anchor to scope to
  if (!anchor) {
    if (clickBest(document.querySelectorAll('[role="radio"],[role="option"],[role="menuitemradio"],[role="checkbox"]'))) return true;
    if (clickBest(document.querySelectorAll('label, [data-value], .appsMaterialWizToggleRadiogroupEl'))) return true;
  }

  console.warn(`[VoxForm] ❌ No match for "${value}"`);
  return false;
}

// ---------------------------------------------------------------------------
// Audio recording — VAD (voice-activity detection) based stop
// Records until silence is detected (user stops talking), max 15s
// ---------------------------------------------------------------------------

function recordAnswer(stream, maxDurationMs = 15000, onTick = null) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let recorder;

    // Set up AudioContext for silence detection
    let audioCtx, analyser, silenceTimer, tickInterval;
    const SILENCE_THRESHOLD = 0.01;   // RMS below this = silence
    const SILENCE_DURATION_MS = 1500; // stop after 1.5s of silence
    const MIN_SPEECH_MS = 800;        // don't stop before 0.8s of audio

    try {
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch (e) { reject(e); return; }

    recorder.ondataavailable = (e) => { if (e.data?.size > 0) chunks.push(e.data); };
    recorder.onstop = () => {
      if (audioCtx) { try { audioCtx.close(); } catch (_) {} }
      if (tickInterval) clearInterval(tickInterval);
      if (silenceTimer) clearTimeout(silenceTimer);
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      console.log(`[VoxForm] Recorded ${blob.size} bytes`);
      resolve(blob);
    };
    recorder.onerror = (e) => reject(e.error || new Error('MediaRecorder error'));
    recorder.start(100);

    const startTime = Date.now();

    // VAD via Web Audio API
    try {
      audioCtx = new AudioContext();
      const source = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);

      const buf = new Float32Array(analyser.fftSize);
      let speechDetected = false;

      const checkSilence = () => {
        if (recorder.state !== 'recording') return;
        analyser.getFloatTimeDomainData(buf);
        const rms = Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length);
        const elapsed = Date.now() - startTime;

        if (rms > SILENCE_THRESHOLD) {
          // User is speaking — cancel any pending silence stop
          speechDetected = true;
          if (silenceTimer) { clearTimeout(silenceTimer); silenceTimer = null; }
          if (onTick) onTick('🎙 Listening…');
        } else if (speechDetected && elapsed > MIN_SPEECH_MS && !silenceTimer) {
          // Silence after speech — start countdown
          if (onTick) onTick('⏸ Done? (stopping soon…)');
          silenceTimer = setTimeout(() => {
            if (recorder.state === 'recording') recorder.stop();
          }, SILENCE_DURATION_MS);
        } else if (!speechDetected) {
          if (onTick) onTick('🔴 Waiting for speech…');
        }
      };

      // Poll every 100ms
      const vadInterval = setInterval(() => {
        if (recorder.state !== 'recording') { clearInterval(vadInterval); return; }
        checkSilence();
      }, 100);

    } catch (e) {
      // AudioContext not available — fall back to fixed timer
      console.warn('[VoxForm] VAD unavailable, using fixed timer:', e.message);
      if (onTick) {
        let remaining = Math.round(maxDurationMs / 1000);
        onTick(`🔴 ${remaining}s`);
        tickInterval = setInterval(() => {
          remaining--;
          if (remaining > 0) onTick(`🔴 ${remaining}s`);
          else clearInterval(tickInterval);
        }, 1000);
      }
    }

    // Hard max duration safety net
    setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, maxDurationMs);
  });
}

// ---------------------------------------------------------------------------
// Send audio to backend
// ---------------------------------------------------------------------------

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function sendAudio(audioBlob, field) {
  const boundary = '----VoxFormBoundary' + Math.random().toString(36).slice(2);
  const base64Audio = await blobToBase64(audioBlob);
  const mimeType = audioBlob.type || 'audio/webm';

  const textParts = [
    ['form_id', SESSION_FORM_ID],
    ['field_id', field.selector],
    ['field_label', field.label || ''],
    ['field_type', field.type || 'text'],
  ];
  if (field.options?.length) textParts.push(['field_options', JSON.stringify(field.options)]);

  let body = '';
  for (const [name, value] of textParts) {
    body += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  }
  body += `--${boundary}\r\nContent-Disposition: form-data; name="audio_stream"; filename="answer.webm"\r\nContent-Type: ${mimeType}\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64Audio}\r\n`;
  body += `--${boundary}--\r\n`;

  return new Promise((resolve, reject) => {
    if (!chrome.runtime?.id) { reject(new Error('Extension context invalidated — please refresh the page.')); return; }
    chrome.runtime.sendMessage(
      {
        type: 'VOXFORM_FETCH',
        url: `${state.ui.BACKEND}/api/voice-input`,
        method: 'POST',
        headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
        body,
      },
      (response) => {
        if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
        if (!response) { reject(new Error('No response from background')); return; }
        if (!response.ok) { reject(new Error(`HTTP ${response.status}: ${JSON.stringify(response.data)}`)); return; }
        resolve(response.data);
      }
    );
  });
}

// ---------------------------------------------------------------------------
// Build natural question
// ---------------------------------------------------------------------------

function buildQuestion(field) {
  const rawLabel = (field.label || '').trim();
  const type = field.type || 'text';
  let label = rawLabel;

  const looksLikeSelector = (
    /[#\[\]>~+*=]/.test(label) || /nth-of-type|nth-child/.test(label) ||
    label.startsWith('.') || /^(input|div|span|select|textarea|form)\b/.test(label) ||
    /^entry\.\d+/.test(label) || label.length > 150
  );

  if (looksLikeSelector) {
    const m = label.match(/\[name="([^"]+)"\]/) || label.match(/\[aria-label="([^"]+)"\]/);
    label = m ? m[1].replace(/[._-]/g, ' ').replace(/entry\s*/gi, '').trim() : '';
  }

  if (!label || label.length < 2) {
    return field.options?.length ? `Please choose: ${field.options.slice(0, 4).join(', ')}` : 'Please provide your answer';
  }

  if (label.endsWith('?')) {
    if ((type === 'radio' || type === 'select') && field.options?.length)
      return `${label} Your options are: ${field.options.join(', ')}`;
    return label;
  }

  if ((type === 'radio' || type === 'select') && field.options?.length)
    return `For "${label}", please choose one of: ${field.options.join(', ')}`;
  if (type === 'checkbox' && field.options?.length)
    return `For "${label}", you can choose one or more of: ${field.options.join(', ')}`;
  if (type === 'email') return `What is your email address for ${label}?`;
  if (type === 'number') return `Please say a number for ${label}`;
  if (type === 'date') return `What is the date for ${label}?`;
  if (type === 'textarea') return `Please describe: ${label}`;
  return `What is your ${label}?`;
}

// ---------------------------------------------------------------------------
// Bulk session — one recording fills all fields at once
// ---------------------------------------------------------------------------

async function sendBulkAudio(audioBlob, fields) {
  const boundary = '----VoxFormBoundary' + Math.random().toString(36).slice(2);
  const base64Audio = await blobToBase64(audioBlob);
  const mimeType = audioBlob.type || 'audio/webm';

  let body = '';
  body += `--${boundary}\r\nContent-Disposition: form-data; name="form_id"\r\n\r\n${SESSION_FORM_ID}\r\n`;
  body += `--${boundary}\r\nContent-Disposition: form-data; name="fields_json"\r\n\r\n${JSON.stringify(fields)}\r\n`;
  body += `--${boundary}\r\nContent-Disposition: form-data; name="audio_stream"; filename="answer.webm"\r\nContent-Type: ${mimeType}\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64Audio}\r\n`;
  body += `--${boundary}--\r\n`;

  return new Promise((resolve, reject) => {
    if (!chrome.runtime?.id) { reject(new Error('Extension context invalidated — please refresh the page.')); return; }
    chrome.runtime.sendMessage(
      {
        type: 'VOXFORM_FETCH',
        url: `${state.ui.BACKEND}/api/voice-bulk`,
        method: 'POST',
        headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
        body,
      },
      (response) => {
        if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
        if (!response) { reject(new Error('No response from background')); return; }
        if (!response.ok) { reject(new Error(`HTTP ${response.status}: ${JSON.stringify(response.data)}`)); return; }
        resolve(response.data);
      }
    );
  });
}

async function runBulkSession() {
  const { fields, ui } = state;

  // Tell user what to say
  const fieldNames = fields.map(f => f.label || 'field').join(', ');
  await sayAndUnmute(`Please say all your answers at once. For example: my name is John, my email is john at gmail dot com. Fields are: ${fieldNames}`);
  if (!state.active) return;

  let attempt = 0;
  const MAX_ATTEMPTS = 3;

  // Track which fields still need values
  let pendingFields = [...fields];

  while (pendingFields.length > 0 && attempt < MAX_ATTEMPTS && state.active) {
    attempt++;

    // Record one long utterance
    ui.showStatus('🔴 Waiting for speech…');
    let audioBlob;
    try {
      audioBlob = await recordAnswer(state.stream, 30000, (msg) => ui.showStatus(msg));
    } catch (err) {
      console.error('[VoxForm] Recording error:', err);
      break;
    }
    if (!state.active) break;

    ui.showStatus('⏳ Processing all fields…');
    let result;
    try {
      result = await sendBulkAudio(audioBlob, pendingFields);
    } catch (err) {
      console.error('[VoxForm] Bulk backend error:', err);
      if (err.message?.includes('Extension context invalidated')) {
        ui.showStatus('❌ Extension reloaded. Please refresh the page.');
        endSession();
        return;
      }
      continue;
    }

    const { transcript, values, validation_errors, missing_required } = result;
    console.log('[VoxForm] Bulk transcript:', transcript);
    console.log('[VoxForm] Bulk values:', values);
    console.log('[VoxForm] Bulk missing:', missing_required);

    if (!transcript) {
      await sayAndUnmute("I didn't catch that. Please try again.");
      continue;
    }

    // Fill all fields that got valid values
    let filledCount = 0;
    for (const field of pendingFields) {
      const val = values[field.selector];
      if (val) {
        await autofillField(field, val);
        state.filledValues[field.selector] = val;
        state.transcriptHistory.push({ field: field.label, transcript, value: val, confidence: 1.0 });
        ui.showStatus(`✅ ${field.label} → ${val}`);
        console.log(`[VoxForm] ✅ Bulk filled "${field.label}" → "${val}"`);
        filledCount++;
        await new Promise(r => setTimeout(r, 150)); // small delay between fills
      }
    }

    // Speak validation errors
    const errMessages = Object.values(validation_errors);
    if (errMessages.length > 0) {
      const clarification = getClarificationPrompt(result);
      await sayAndUnmute(clarification || `Some values had issues: ${errMessages.join('. ')}`);
    }

    // Update pending fields to only those still missing
    pendingFields = fields.filter(f => missing_required.includes(f.selector));

    if (pendingFields.length === 0) break;

    // Re-prompt for missing fields
    if (attempt < MAX_ATTEMPTS) {
      const missingNames = pendingFields.map(f => f.label || 'field').join(', ');
      await sayAndUnmute(`I still need: ${missingNames}. Please say those values.`);
    }
  }

  // Check if all required fields are filled before submitting
  const totalFilled = Object.keys(state.filledValues).length;
  const total = fields.length;

  if (pendingFields.length > 0) {
    const missingNames = pendingFields.map(f => f.label || 'field').join(', ');
    await sayAndUnmute(`Could not fill: ${missingNames}. Filled ${totalFilled} of ${total} fields.`);
  } else {
    await sayAndUnmute(`All ${total} fields filled. Submitting the form now.`);
    // Auto-submit: click the submit button if present
    const submitBtn = document.querySelector(
      'button[type="submit"], input[type="submit"], [role="button"][jsaction*="submit"], .freebirdFormviewerViewNavigationSubmitButton'
    );
    if (submitBtn) {
      submitBtn.click();
      console.log('[VoxForm] ✅ Form submitted');
      ui.showStatus('🎉 Form submitted!');
    } else {
      ui.showStatus(`🎉 Done! Filled ${totalFilled} of ${total} fields. Please submit manually.`);
    }
  }

  setTimeout(ui.hideStatus, 6000);
  endSession();
}

async function startBulkSession(fields, fab, ui) {
  if (state.active) return;

  state.active = true;
  state.fields = fields;
  state.currentIndex = 0;
  state.filledValues = {};
  state.transcriptHistory = [];
  state.fab = fab;
  state.ui = ui;

  try {
    state.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    console.log('[VoxForm] Microphone access granted:', state.stream.getAudioTracks()[0]?.label);
  } catch (err) {
    const msg = err.name === 'NotAllowedError'
      ? '❌ Microphone blocked. Allow microphone access and try again.'
      : `❌ Microphone error: ${err.message}`;
    ui.showStatus(msg);
    await speak(msg);
    setTimeout(ui.hideStatus, 6000);
    state.active = false;
    return;
  }

  fab.textContent = '⏹';
  fab.style.background = '#e74c3c';
  fab.title = 'Click to stop session';
  fab.onclick = () => { speak('Session stopped.'); endSession(); };

  await runBulkSession();
}

// ---------------------------------------------------------------------------
// Main session loop — retries up to 3 times per field
// ---------------------------------------------------------------------------

async function runSession() {
  const { fields, ui } = state;

  for (let i = state.currentIndex; i < fields.length; i++) {
    if (!state.active) break;
    state.currentIndex = i;
    const field = fields[i];

    ui.highlightField(field.selector);
    const question = buildQuestion(field);
    ui.showStatus(`🎙 ${question}`);
    console.log(`[VoxForm] Field ${i + 1}/${fields.length}: "${question}" (type: ${field.type})`);

    // Speak question with mic muted
    await sayAndUnmute(question);
    if (!state.active) break;

    // Try up to 3 times to get a valid answer
    let filled = false;
    for (let attempt = 0; attempt < 3 && !filled && state.active; attempt++) {
      if (attempt > 0) {
        const retryMsg = attempt === 1
          ? `Let me ask again — ${question}`
          : `One more try — ${question}`;
        await sayAndUnmute(retryMsg);
      }

      // Record — VAD stops automatically when user finishes speaking
      let audioBlob;
      try {
        audioBlob = await recordAnswer(state.stream, 15000, (msg) => {
          ui.showStatus(`${msg}`);
        });
      } catch (err) {
        console.error('[VoxForm] Recording error:', err);
        break;
      }

      if (!state.active) break;

      // Send to backend
      ui.showStatus('⏳ Processing…');
      let result;
      try {
        result = await sendAudio(audioBlob, field);
      } catch (err) {
        console.error('[VoxForm] Backend error:', err);
        if (err.message?.includes('Extension context invalidated')) {
          ui.showStatus('❌ Extension reloaded. Please refresh the page.');
          endSession();
          return;
        }
        continue;
      }

      const { transcript, mapped_value: value, confidence, validation_error, clarification_prompt } = result;
      console.log(`[VoxForm] Attempt ${attempt + 1}: transcript="${transcript}", value="${value}", confidence=${confidence}, error=${validation_error || 'none'}`);

      // Validation error
      if (validation_error) {
        await sayAndUnmute(getClarificationPrompt({ clarification_prompt, validation_error }, field.label));
        continue;
      }

      // Empty response
      if (!transcript || !value) {
        if (attempt < 2) await sayAndUnmute(getClarificationPrompt(result, field.label));
        continue;
      }

      // Low confidence — ask for confirmation
      if (confidence < 0.5) {
        await sayAndUnmute(`I heard "${value}" — is that right? Say yes to confirm or repeat your answer.`);
        let confirmBlob;
        try {
          confirmBlob = await recordAnswer(state.stream, 8000, (msg) => {
            ui.showStatus(`${msg}`);
          });
          const confirmResult = await sendAudio(confirmBlob, field);
          const confirmText = (confirmResult.transcript || '').toLowerCase();
          if (confirmText.includes('yes') || confirmText.includes('correct') || confirmText.includes('right')) {
            // confirmed — fall through to fill
          } else if (confirmResult.mapped_value && confirmResult.confidence >= 0.5) {
            // better answer given
            await autofillField(field, confirmResult.mapped_value);
            state.filledValues[field.selector] = confirmResult.mapped_value;
            state.transcriptHistory.push({ field: field.label, transcript: confirmResult.transcript, value: confirmResult.mapped_value, confidence: confirmResult.confidence });
            ui.showStatus(`✅ "${field.label}" → ${confirmResult.mapped_value}`);
            await sayAndUnmute(`Got it, ${confirmResult.mapped_value}.`);
            filled = true;
            break;
          } else {
            continue;
          }
        } catch { /* fall through with original */ }
      }

      // Fill the field
      await autofillField(field, value);
      state.filledValues[field.selector] = value;
      state.transcriptHistory.push({ field: field.label, transcript, value, confidence });
      ui.showStatus(`✅ "${field.label}" → ${value}`);
      console.log(`[VoxForm] ✅ Filled "${field.label}" with: "${value}"`);
      await sayAndUnmute(`Got it.`);
      filled = true;
    }

    if (!filled) {
      console.warn(`[VoxForm] ⚠️ Could not fill "${field.label}" after 3 attempts`);
      await sayAndUnmute(`Moving on to the next question.`);
    }
  }

  // Done
  ui.highlightField(null);
  const filledCount = Object.keys(state.filledValues).length;
  const total = fields.length;
  ui.showStatus(`🎉 Done! Filled ${filledCount} of ${total} fields.`);
  await sayAndUnmute(`All done! I filled ${filledCount} out of ${total} fields.`);
  setTimeout(ui.hideStatus, 5000);
  endSession();
}

// ---------------------------------------------------------------------------
// Start / End
// ---------------------------------------------------------------------------

async function startSession(fields, fab, ui) {
  if (state.active) return;

  state.active = true;
  state.fields = fields;
  state.currentIndex = 0;
  state.filledValues = {};
  state.transcriptHistory = [];
  state.fab = fab;
  state.ui = ui;

  try {
    state.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    console.log('[VoxForm] Microphone access granted:', state.stream.getAudioTracks()[0]?.label);
  } catch (err) {
    const msg = err.name === 'NotAllowedError'
      ? '❌ Microphone blocked. Allow microphone access and try again.'
      : `❌ Microphone error: ${err.message}`;
    ui.showStatus(msg);
    await speak(msg);
    setTimeout(ui.hideStatus, 6000);
    state.active = false;
    fab.textContent = '🎤';
    fab.style.background = '#4f46e5';
    return;
  }

  fab.textContent = '⏹';
  fab.style.background = '#e74c3c';
  fab.title = 'Click to stop session';
  fab.onclick = () => { speak('Session stopped.'); endSession(); };

  await sayAndUnmute(`Starting voice form. I will ask you ${fields.length} question${fields.length !== 1 ? 's' : ''}.`);
  await runSession();
}

function endSession() {
  state.active = false;
  if (state.stream) {
    state.stream.getTracks().forEach(t => t.stop());
    state.stream = null;
  }
  if (state.fab) {
    state.fab.textContent = '🎤';
    state.fab.style.background = '#4f46e5';
    state.fab.title = 'Start VoxForm voice session';
    state.fab.onclick = null;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

window.VoxFormSession = {
  start: startSession,
  startBulk: startBulkSession,
  stop: endSession,
  isActive: () => state.active,
};
