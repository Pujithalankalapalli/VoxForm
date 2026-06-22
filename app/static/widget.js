// VoxForm Widget JS — Global mic button, context-aware voice handling
// One mic button at bottom handles ALL actions based on current screen context

const BACKEND = window.location.origin;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const state = {
  mode: 'create',
  activeTab: 'templates',
  schema: null,
  formData: {},
  activeFieldIndex: 0,   // which field is currently focused for voice fill
  recording: false,
  mediaRecorder: null,
  audioChunks: [],
  stream: null,
  templates: [],
  selectedTemplate: null,
};

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
function authHeaders(extra = {}) {
  const token = localStorage.getItem('token');
  return token
    ? { 'Authorization': 'Bearer ' + token, ...extra }
    : { ...extra };
}

async function api(path, opts = {}) {
  opts.headers = authHeaders(opts.headers || {});
  const resp = await fetch(BACKEND + path, opts);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${await resp.text()}`);
  return resp.json();
}

// ---------------------------------------------------------------------------
// Message bar (replaces voice narration)
// ---------------------------------------------------------------------------
function msg(text, type = 'info', duration = 4000) {
  const el = document.getElementById('vf-message');
  if (!el) return;
  el.textContent = text;
  el.className = `vf-msg vf-msg-${type}`;
  el.style.display = 'block';
  clearTimeout(el._timer);
  if (duration > 0) el._timer = setTimeout(() => { el.style.display = 'none'; }, duration);
}

function setStatus(text) {
  const el = document.getElementById('vf-mic-status');
  if (el) el.textContent = text;
}

function getClarificationPrompt(payload, fallbackFieldLabel) {
  const direct = payload && payload.clarification_prompt ? String(payload.clarification_prompt) : '';
  if (direct) return direct;
  const map = payload && typeof payload === 'object' ? (payload.clarification_messages || {}) : {};
  const first = Object.values(map || {}).find(Boolean);
  if (first) return String(first);
  if (payload && payload.validation_error) return String(payload.validation_error);
  if (fallbackFieldLabel) return `Please repeat your answer for ${fallbackFieldLabel}.`;
  return 'Please repeat your answer.';
}

// ---------------------------------------------------------------------------
// Global mic button — context-aware
// ---------------------------------------------------------------------------
window.toggleGlobalMic = async function() {
  if (state.recording) {
    stopRecording();
    return;
  }

  const btn = document.getElementById('vf-global-mic');
  btn.classList.add('recording');
  btn.textContent = '⏹';
  setStatus('🔴 Listening…');

  try {
    await startRecording(async (blob) => {
      btn.classList.remove('recording');
      btn.textContent = '🎤';
      setStatus('⏳ Processing…');
      await handleVoiceByContext(blob);
      setStatus('Click 🎤 to speak');
    });
  } catch (e) {
    btn.classList.remove('recording');
    btn.textContent = '🎤';
    setStatus('Mic error — check permissions');
    msg('Microphone error: ' + e.message, 'error');
  }
};

async function handleVoiceByContext(blob) {
  // Context: fill mode → bulk extract all fields from one sentence
  if (state.mode === 'fill' && state.schema?.fields?.length) {
    await handleVoiceBulkFill(blob);
    return;
  }
  // Context: create mode → intent detection
  await handleVoiceCreate(blob);
}

// ---------------------------------------------------------------------------
// Voice in FILL mode — ONE sentence fills ALL fields via /api/voice-bulk
// e.g. "my name is John, email is john@gmail.com, place is Hyderabad"
// ---------------------------------------------------------------------------
async function handleVoiceBulkFill(blob) {
  const fields = state.schema.fields;

  // FIX 3: only send unfilled fields to the bulk API
  const unfilledFields = fields.filter(f => !state.formData[f.id]?.toString().trim());
  const targetFields = unfilledFields.length > 0 ? unfilledFields : fields;

  const bulkFields = targetFields.map(f => ({
    ...f,
    selector: f.selector || f.id,
  }));

  const fd = new FormData();
  fd.append('audio_stream', blob, 'answer.webm');
  fd.append('form_id', 'widget-session');
  fd.append('fields_json', JSON.stringify(bulkFields));

  try {
    const resp = await fetch(`${BACKEND}/api/voice-bulk`, { method: 'POST', body: fd });
    const data = await resp.json();
    const transcript = (data.transcript || '').trim();

    setTranscript(transcript);

    const lower = transcript.toLowerCase().trim();
    if (lower.includes('submit') || lower === 'done' || lower === 'finish') {
      showSubmitConfirmation(); return;
    }

    if (!transcript) {
      msg("Didn't catch that. Try again.", 'error'); return;
    }

    const values = data.values || {};
    const errors = data.validation_errors || {};

    let filledCount = 0;
    for (const field of targetFields) {
      const val = values[field.id];
      if (val) {
        applyValueToField(field, val);
        state.formData[field.id] = val;
        filledCount++;
      }
    }

    updateProgress();

    const errMsgs = Object.values(errors);
    if (errMsgs.length) {
      const clarification = getClarificationPrompt(data);
      msg(`⚠️ ${clarification || errMsgs[0]}`, 'error', 6000);
      setStatus(clarification || errMsgs[0]);
    } else if (filledCount > 0) {
      msg(`✅ Filled ${filledCount} field${filledCount !== 1 ? 's' : ''}`);
    } else {
      msg("Couldn't match any fields. Please repeat your answer clearly.", 'error', 6000);
    }

    // FIX 4: check ALL fields for completion after every fill
    widgetCheckAllFilledAndPrompt();

  } catch (e) {
    msg('Voice error: ' + e.message, 'error');
  }
}

// FIX 4: centralized completion check for widget
function widgetCheckAllFilledAndPrompt() {
  if (!state.schema) return;
  const fields = state.schema.fields;
  const requiredMissing = fields.filter(f => f.required && !state.formData[f.id]?.toString().trim());
  const totalUnfilled = fields.filter(f => !state.formData[f.id]?.toString().trim());

  if (requiredMissing.length === 0 && totalUnfilled.length === 0) {
    showSubmitConfirmation();
  } else if (requiredMissing.length === 0 && totalUnfilled.length > 0) {
    // All required done, optional remain — still prompt
    showSubmitConfirmation();
  } else {
    const missingLabels = requiredMissing.map(f => f.label).join(', ');
    setStatus(`Still needed: ${missingLabels} — click 🎤 to continue`);
  }
}

// FIX 1: per-field voice fill for widget
let _wFieldRecording = null;
let _wFieldRecorder = null, _wFieldStream = null, _wFieldChunks = [];

window.toggleWidgetFieldMic = async function(fieldId) {
  if (_wFieldRecording === fieldId) {
    if (_wFieldRecorder?.state === 'recording') _wFieldRecorder.stop();
    return;
  }
  if (_wFieldRecording) {
    if (_wFieldRecorder?.state === 'recording') _wFieldRecorder.stop();
    await new Promise(r => setTimeout(r, 200));
  }
  const field = state.schema?.fields.find(f => f.id === fieldId);
  if (!field) return;

  const btn = document.getElementById(`wfield-mic-${fieldId}`);
  _wFieldRecording = fieldId;
  if (btn) { btn.textContent = '⏹'; btn.style.background = '#fee2e2'; btn.style.borderColor = '#fca5a5'; }
  setStatus(`🔴 Listening for "${field.label}"…`);

  try {
    _wFieldStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    _wFieldChunks = [];
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    _wFieldRecorder = new MediaRecorder(_wFieldStream, { mimeType: mime });
    _wFieldRecorder.ondataavailable = e => { if (e.data?.size > 0) _wFieldChunks.push(e.data); };
    _wFieldRecorder.onstop = async () => {
      _wFieldRecording = null;
      if (btn) { btn.textContent = '🎤'; btn.style.background = ''; btn.style.borderColor = ''; }
      _wFieldStream?.getTracks().forEach(t => t.stop());
      setStatus('⏳ Processing…');
      await processWidgetFieldVoice(field, new Blob(_wFieldChunks, { type: mime }));
      setStatus('Click 🎤 to speak');
    };
    _wFieldRecorder.start(100);
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(_wFieldStream);
    const analyser = ctx.createAnalyser(); analyser.fftSize = 512;
    src.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    let speech = false, silTimer = null, t0 = Date.now();
    const vad = setInterval(() => {
      if (_wFieldRecording !== fieldId) { clearInterval(vad); ctx.close(); return; }
      analyser.getFloatTimeDomainData(buf);
      const rms = Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length);
      if (rms > 0.01) { speech = true; if (silTimer) { clearTimeout(silTimer); silTimer = null; } }
      else if (speech && Date.now() - t0 > 800 && !silTimer) silTimer = setTimeout(() => { if (_wFieldRecorder?.state === 'recording') _wFieldRecorder.stop(); }, 1500);
    }, 100);
    setTimeout(() => { if (_wFieldRecorder?.state === 'recording') _wFieldRecorder.stop(); }, 12000);
  } catch (e) {
    _wFieldRecording = null;
    if (btn) { btn.textContent = '🎤'; btn.style.background = ''; btn.style.borderColor = ''; }
    msg('Mic error: ' + e.message, 'error');
  }
};

async function processWidgetFieldVoice(field, blob) {
  const fd = new FormData();
  fd.append('audio_stream', blob, 'answer.webm');
  fd.append('form_id', 'widget-session');
  fd.append('field_id', field.id);
  fd.append('field_label', field.label || '');
  fd.append('field_type', field.type || 'text');
  if (field.options?.length) fd.append('field_options', JSON.stringify(field.options));
  try {
    const resp = await fetch(`${BACKEND}/api/voice-input`, { method: 'POST', body: fd });
    const data = await resp.json();
    setTranscript(data.transcript || '');
    if (data.validation_error) {
      const clarification = getClarificationPrompt(data, field.label || field.id);
      msg(`⚠️ ${clarification}`, 'error', 5000);
      setStatus(clarification);
      return;
    }
    if (data.mapped_value) {
      applyValueToField(field, data.mapped_value);
      state.formData[field.id] = data.mapped_value;
      updateProgress();
      msg(`✅ ${field.label}: ${data.mapped_value}`, 'success');
      // FIX 4: check completion after per-field fill too
      widgetCheckAllFilledAndPrompt();
    } else {
      msg("Couldn't extract a value. Try again.", 'error');
    }
  } catch (e) {
    msg('Voice error: ' + e.message, 'error');
  }
}

function advanceField(delta) {
  const fields = state.schema?.fields || [];
  state.activeFieldIndex = Math.max(0, Math.min(fields.length - 1, state.activeFieldIndex + delta));
  highlightActiveField();
  const f = fields[state.activeFieldIndex];
  if (f) msg(`Now on: ${f.label}`);
}

function advanceToNextEmpty() {
  const fields = state.schema?.fields || [];
  // Find next empty field after current
  for (let i = state.activeFieldIndex + 1; i < fields.length; i++) {
    if (!state.formData[fields[i].id]) {
      state.activeFieldIndex = i;
      highlightActiveField();
      msg(`Next: ${fields[i].label}`);
      return;
    }
  }
  // All filled
  msg('All fields filled! Say "submit" or click Submit.', 'info', 6000);
}

function highlightActiveField() {
  document.querySelectorAll('.vf-fill-field').forEach(el => el.classList.remove('vf-active-field'));
  const field = state.schema?.fields[state.activeFieldIndex];
  if (field) {
    const el = document.getElementById(`wrap-${field.id}`);
    if (el) {
      el.classList.add('vf-active-field');
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

// ---------------------------------------------------------------------------
// Voice in CREATE mode — intent detection
// ---------------------------------------------------------------------------
async function handleVoiceCreate(blob) {
  const fd = new FormData();
  fd.append('audio_stream', blob, 'command.webm');
  fd.append('mode', 'create');

  try {
    const resp = await fetch(`${BACKEND}/api/voice-to-value`, { method: 'POST', body: fd });
    const data = await resp.json();
    const transcript = data.transcript || '';
    const intent = data.intent;
    const params = data.params || {};

    setTranscript(transcript);

    if (intent === 'select_template') {
      await useTemplateById(params.template);

    } else if (intent === 'add_field' && params.label) {
      if (!state.schema) state.schema = { form_name: 'My Form', fields: [] };
      state.schema.fields.push({
        id: params.label.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
        label: params.label,
        type: params.type || 'text',
        required: params.required || false,
        options: params.options || null,
        prompt: `What is your ${params.label.toLowerCase()}?`,
        validation: {},
      });
      renderBuilderFields();
      // Only switch to builder tab if we're in create mode — don't disrupt fill mode
      if (state.mode === 'create') setTab('builder');
      msg(`Added field: ${params.label}`);

    } else if (intent === 'remove_field' && params.label) {
      if (state.schema) {
        const idx = state.schema.fields.findIndex(f =>
          f.label.toLowerCase().includes(params.label.toLowerCase()));
        if (idx >= 0) {
          const removed = state.schema.fields.splice(idx, 1)[0];
          renderBuilderFields();
          msg(`Removed: ${removed.label}`);
        } else {
          msg(`Field "${params.label}" not found`, 'error');
        }
      }

    } else if (intent === 'submit_form') {
      // Only switch to fill+submit if we have a schema
      if (state.schema?.fields?.length) {
        setMode('fill');
        setTimeout(doSubmit, 500);
      } else {
        msg('No form loaded yet', 'error');
      }

    } else if (intent === 'next_field') {
      // Stay in create mode — "next field" means go to builder tab
      if (state.schema?.fields?.length) {
        setTab('builder');
        msg('Switched to builder');
      }

    } else {
      // Treat as form description → generate schema
      if (transcript) {
        setStatus('⏳ Generating form schema…');
        const schResp = await fetch(`${BACKEND}/api/voice-to-schema`, {
          method: 'POST',
          body: (() => { const f = new FormData(); f.append('transcript', transcript); return f; })(),
        });
        const schData = await schResp.json();
        if (schData.schema) {
          state.schema = schData.schema;
          document.getElementById('form-title').value = schData.schema.form_name || 'My Form';
          renderBuilderFields();
          if (state.mode === 'create') setTab('builder');
          msg(`Created: ${schData.schema.form_name} (${schData.schema.fields.length} fields)`);
        }
      }
    }
  } catch (e) {
    msg('Voice error: ' + e.message, 'error');
  }
}

function setTranscript(text) {
  const el = document.getElementById('vf-transcript');
  if (el) el.textContent = text ? `"${text}"` : '';
}

// ---------------------------------------------------------------------------
// Audio recording with VAD
// ---------------------------------------------------------------------------
async function startRecording(onDone) {
  state.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  state.audioChunks = [];
  state.recording = true;

  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus' : 'audio/webm';
  state.mediaRecorder = new MediaRecorder(state.stream, { mimeType });
  state.mediaRecorder.ondataavailable = e => { if (e.data?.size > 0) state.audioChunks.push(e.data); };
  state.mediaRecorder.onstop = () => {
    state.recording = false;
    state.stream?.getTracks().forEach(t => t.stop());
    onDone(new Blob(state.audioChunks, { type: mimeType }));
  };
  state.mediaRecorder.start(100);

  // VAD
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(state.stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  src.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  let speechDetected = false, silenceTimer = null;
  const startTime = Date.now();

  const vad = setInterval(() => {
    if (!state.recording) { clearInterval(vad); ctx.close(); return; }
    analyser.getFloatTimeDomainData(buf);
    const rms = Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length);
    if (rms > 0.01) {
      speechDetected = true;
      if (silenceTimer) { clearTimeout(silenceTimer); silenceTimer = null; }
    } else if (speechDetected && Date.now() - startTime > 800 && !silenceTimer) {
      silenceTimer = setTimeout(() => stopRecording(), 1500);
    }
  }, 100);

  setTimeout(() => stopRecording(), 15000);
}

function stopRecording() {
  if (state.mediaRecorder?.state === 'recording') state.mediaRecorder.stop();
}

// ---------------------------------------------------------------------------
// Mode / Tab switching
// ---------------------------------------------------------------------------
window.setMode = function(m) {
  state.mode = m;
  document.getElementById('panel-create').style.display = m === 'create' ? 'block' : 'none';
  document.getElementById('panel-fill').style.display = m === 'fill' ? 'block' : 'none';
  document.getElementById('btn-create').classList.toggle('active', m === 'create');
  document.getElementById('btn-fill').classList.toggle('active', m === 'fill');
  if (m === 'fill') {
    renderFillForm();
    setStatus('Click 🎤 and say all your answers in one sentence');
  } else {
    setStatus('Click 🎤 to describe a form or say a command');
  }
};

window.setTab = function(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.vf-tab').forEach((t, i) => {
    const tabs = ['templates', 'builder', 'voice-create'];
    t.classList.toggle('active', tabs[i] === tab);
  });
  ['tab-templates', 'tab-builder', 'tab-voice-create'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = id === `tab-${tab}` ? 'block' : 'none';
  });
};

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------
async function loadTemplates() {
  try {
    const data = await api('/api/templates');
    state.templates = data.templates || [];
    renderTemplateGrid();
  } catch (e) {
    msg('Could not load templates: ' + e.message, 'error');
  }
}

function renderTemplateGrid() {
  const grid = document.getElementById('template-grid');
  if (!grid) return;
  grid.innerHTML = state.templates.map(t => `
    <div class="vf-tmpl-card" id="tmpl-${t.id}" onclick="selectTemplate('${t.id}')">
      <h3>${t.name}</h3>
      <p>${t.description}</p>
      <span class="vf-badge">${t.field_count} fields</span>
    </div>`).join('');
}

window.selectTemplate = function(id) {
  state.selectedTemplate = id;
  document.querySelectorAll('.vf-tmpl-card').forEach(c => c.classList.remove('selected'));
  document.getElementById(`tmpl-${id}`)?.classList.add('selected');
};

window.useTemplate = async function() {
  if (!state.selectedTemplate) { msg('Select a template first', 'error'); return; }
  await useTemplateById(state.selectedTemplate);
};

async function useTemplateById(id) {
  try {
    const tmpl = await api(`/api/templates/${id}`);
    state.schema = { form_name: tmpl.name, fields: tmpl.fields };
    state._lastSchemaId = null;
    document.getElementById('form-title').value = tmpl.name;
    renderBuilderFields();
    if (state.mode === 'create') setTab('builder');
    msg(`Loaded: ${tmpl.name}`);
  } catch (e) {
    msg('Template not found: ' + id, 'error');
  }
}

window.startBlank = function() {
  state.schema = { form_name: 'My Form', fields: [] };
  state._lastSchemaId = null;
  document.getElementById('form-title').value = 'My Form';
  renderBuilderFields();
  if (state.mode === 'create') setTab('builder');
};

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------
function renderBuilderFields() {
  const list = document.getElementById('field-list');
  const count = document.getElementById('field-count');
  if (!list || !state.schema) return;
  const fields = state.schema.fields || [];
  count.textContent = `${fields.length} field${fields.length !== 1 ? 's' : ''}`;
  list.innerHTML = fields.map((f, i) => `
    <div class="vf-field-item">
      <div class="vf-field-info">
        <div class="vf-field-label">${f.label}${f.required ? '<span class="vf-req-badge">*</span>' : ''}</div>
        <div class="vf-field-meta">${f.type}${f.options ? ' · ' + f.options.slice(0, 3).join(', ') : ''}</div>
      </div>
      <div class="vf-field-actions">
        <button class="vf-icon-btn" onclick="removeField(${i})" title="Remove">✕</button>
      </div>
    </div>`).join('');
}

window.onTypeChange = function() {
  const type = document.getElementById('new-type').value;
  document.getElementById('options-row').style.display =
    ['select', 'radio', 'checkbox'].includes(type) ? 'block' : 'none';
};

window.addField = function() {
  const label = document.getElementById('new-label').value.trim();
  const type = document.getElementById('new-type').value;
  const required = document.getElementById('new-required').checked;
  const optStr = document.getElementById('new-options').value.trim();
  if (!label) { msg('Enter a field label', 'error'); return; }
  if (!state.schema) state.schema = { form_name: document.getElementById('form-title').value || 'My Form', fields: [] };
  state.schema.fields.push({
    id: label.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
    label, type, required,
    options: optStr ? optStr.split(',').map(s => s.trim()).filter(Boolean) : null,
    prompt: `What is your ${label.toLowerCase()}?`,
    validation: {},
  });
  document.getElementById('new-label').value = '';
  document.getElementById('new-options').value = '';
  document.getElementById('new-required').checked = false;
  renderBuilderFields();
  msg(`Added: ${label}`);
};

window.removeField = function(i) {
  if (!state.schema) return;
  const r = state.schema.fields.splice(i, 1)[0];
  renderBuilderFields();
  msg(`Removed: ${r.label}`);
};

window.clearForm = function() {
  state.schema = { form_name: 'My Form', fields: [] };
  document.getElementById('form-title').value = 'My Form';
  renderBuilderFields();
};

window.showSchema = function() {
  const p = document.getElementById('schema-preview');
  const j = document.getElementById('schema-json');
  if (!p || !j) return;
  const v = p.style.display === 'block';
  p.style.display = v ? 'none' : 'block';
  if (!v && state.schema) j.textContent = JSON.stringify(state.schema, null, 2);
};

window.goToFill = function() {
  if (!state.schema?.fields?.length) { msg('Add at least one field first', 'error'); return; }
  state.schema.form_name = document.getElementById('form-title').value || 'My Form';
  state.schema.webhook_url = document.getElementById('widget-webhook-url')?.value.trim() || '';
  // Auto-save schema when going to fill
  fetch(`${BACKEND}/api/save-form`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(state.schema),
  }).catch(() => {});
  setMode('fill');
};

// ---------------------------------------------------------------------------
// Fill form
// ---------------------------------------------------------------------------
function renderFillForm() {
  const container = document.getElementById('fill-fields');
  const title = document.getElementById('fill-form-title');
  if (!container) return;
  if (!state.schema?.fields?.length) {
    container.innerHTML = '<p style="color:#6b7280;font-size:14px">No form loaded. Go to Build mode first.</p>';
    return;
  }
  title.textContent = state.schema.form_name || 'Form';
  // Only reset formData if schema changed (don't wipe on tab switch back)
  if (!state._lastSchemaId || state._lastSchemaId !== state.schema.form_name + state.schema.fields.length) {
    state.formData = {};
    state._lastSchemaId = state.schema.form_name + state.schema.fields.length;
  }
  state.activeFieldIndex = 0;
  container.innerHTML = state.schema.fields.map(f => renderField(f)).join('') + `
    <div style="border-top:1px dashed #e5e7eb;padding-top:16px;margin-top:8px">
      <div style="font-size:12px;font-weight:600;color:#6b7280;margin-bottom:6px">🔗 Webhook URL <span style="font-weight:400;color:#9ca3af">(optional)</span></div>
      <input class="vf-fill-input" type="url" id="field-__webhook_url__" placeholder="https://your-endpoint.com/webhook"
        style="font-size:13px" value="${state.schema.webhook_url || ''}"
        oninput="state.schema.webhook_url=this.value.trim()"/>
    </div>`;
  // Re-apply existing formData values to DOM
  for (const field of state.schema.fields) {
    const val = state.formData[field.id];
    if (val) applyValueToField(field, val);
  }
  updateProgress();
}

function renderField(f) {
  const req = f.required ? '<span style="color:#ef4444;margin-left:4px">*</span>' : '';
  // FIX 1: per-field mic button
  const micBtn = `<button onclick="toggleWidgetFieldMic('${f.id}')" id="wfield-mic-${f.id}" title="Fill by voice" style="padding:3px 8px;border-radius:6px;border:1px solid #e5e7eb;background:#f9fafb;font-size:12px;cursor:pointer;flex-shrink:0">🎤</button>`;
  let input = '';
  if (f.type === 'radio' && f.options?.length) {
    input = `<div class="vf-radio-group" id="group-${f.id}">
      ${f.options.map(opt => `<label class="vf-option-label">
        <input type="radio" name="${f.id}" value="${opt}" onchange="onFieldChange('${f.id}','${opt}')"/> ${opt}
      </label>`).join('')}</div>`;
  } else if (f.type === 'checkbox' && f.options?.length) {
    input = `<div class="vf-checkbox-group" id="group-${f.id}">
      ${f.options.map(opt => `<label class="vf-option-label">
        <input type="checkbox" name="${f.id}" value="${opt}" onchange="onCheckboxChange('${f.id}')"/> ${opt}
      </label>`).join('')}</div>`;
  } else if (f.type === 'select' && f.options?.length) {
    input = `<select class="vf-fill-input" id="field-${f.id}" onchange="onFieldChange('${f.id}',this.value)">
      <option value="">-- Select --</option>
      ${f.options.map(o => `<option value="${o}">${o}</option>`).join('')}</select>`;
  } else if (f.type === 'textarea') {
    input = `<textarea class="vf-fill-input" id="field-${f.id}" rows="3"
      oninput="onFieldChange('${f.id}',this.value)" placeholder="${f.prompt||''}"></textarea>`;
  } else {
    const t = {tel:'tel',email:'email',number:'number',date:'date'}[f.type] || 'text';
    input = `<input class="vf-fill-input" type="${t}" id="field-${f.id}"
      oninput="onFieldChange('${f.id}',this.value)" placeholder="${f.prompt||''}"/>`;
  }
  return `<div class="vf-fill-field" id="wrap-${f.id}">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
      <div class="vf-fill-label">${f.label}${req}</div>
      ${micBtn}
    </div>
    ${input}
    <div class="vf-error" id="err-${f.id}"></div>
  </div>`;
}

window.onFieldChange = function(id, val) {
  state.formData[id] = val;
  document.getElementById(`err-${id}`)?.classList.remove('show');
  updateProgress();
};

window.onCheckboxChange = function(id) {
  const checked = Array.from(document.querySelectorAll(`input[name="${id}"]:checked`)).map(e => e.value);
  state.formData[id] = checked.join(', ');
  updateProgress();
};

function applyValueToField(field, value) {
  const lv = value.toLowerCase().trim();
  if (field.type === 'radio') {
    const radios = document.querySelectorAll(`input[name="${field.id}"]`);
    let matched = false;
    // FIX 2: exact → prefix → contains, prevents "male" matching "female"
    for (const r of radios) {
      if (r.value.toLowerCase() === lv) {
        r.checked = true; r.closest('label')?.classList.add('selected'); matched = true;
      } else { r.checked = false; r.closest('label')?.classList.remove('selected'); }
    }
    if (!matched) {
      for (const r of radios) {
        const rv = r.value.toLowerCase();
        if (lv.startsWith(rv) || rv.startsWith(lv)) {
          r.checked = true; r.closest('label')?.classList.add('selected'); matched = true; break;
        }
      }
    }
    if (!matched) {
      for (const r of radios) {
        const rv = r.value.toLowerCase();
        if (rv.includes(lv) || lv.includes(rv)) {
          r.checked = true; r.closest('label')?.classList.add('selected'); break;
        }
      }
    }
  } else if (field.type === 'checkbox') {
    const parts = value.split(/[,;]\s*/);
    document.querySelectorAll(`input[name="${field.id}"]`).forEach(cb => {
      const match = parts.some(p =>
        cb.value.toLowerCase() === p.toLowerCase().trim() ||
        cb.value.toLowerCase().includes(p.toLowerCase().trim()) ||
        p.toLowerCase().trim().includes(cb.value.toLowerCase()));
      cb.checked = match;
      cb.closest('label')?.classList.toggle('selected', match);
    });
  } else if (field.type === 'select') {
    const sel = document.getElementById(`field-${field.id}`);
    if (sel) {
      let matched = false;
      // FIX 2: exact match first
      for (const o of sel.options) {
        if (o.value.toLowerCase() === lv || o.text.toLowerCase() === lv) {
          sel.value = o.value;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          state.formData[field.id] = o.value;
          matched = true; break;
        }
      }
      // prefix match
      if (!matched) {
        for (const o of sel.options) {
          const ov = o.value.toLowerCase();
          if (ov.startsWith(lv) || lv.startsWith(ov)) {
            sel.value = o.value;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            state.formData[field.id] = o.value;
            matched = true; break;
          }
        }
      }
      // contains match
      if (!matched) {
        for (const o of sel.options) {
          const ov = o.value.toLowerCase();
          if (ov.includes(lv) || lv.includes(ov)) {
            sel.value = o.value;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            state.formData[field.id] = o.value;
            break;
          }
        }
      }
    }
  } else {
    const el = document.getElementById(`field-${field.id}`);
    if (el) el.value = value;
  }
}

function updateProgress() {
  if (!state.schema) return;
  const total = state.schema.fields.length;
  const filled = Object.values(state.formData).filter(v => v?.toString().trim()).length;
  const pct = total ? Math.round((filled / total) * 100) : 0;
  const bar = document.getElementById('fill-progress');
  const info = document.getElementById('fill-step-info');
  if (bar) bar.style.width = pct + '%';
  if (info) info.textContent = `${filled} of ${total} fields filled`;
}

// ---------------------------------------------------------------------------
// Submit confirmation dialog
// ---------------------------------------------------------------------------
function showSubmitConfirmation() {
  document.getElementById('vf-confirm-dialog')?.remove();

  // Build a summary of filled values
  const fields = state.schema?.fields || [];
  const summaryRows = fields.map(f => {
    const val = state.formData[f.id];
    if (!val) return `<tr><td style="padding:4px 8px;color:#9ca3af;font-size:13px">${f.label}</td><td style="padding:4px 8px;color:#9ca3af;font-size:13px;font-style:italic">—</td></tr>`;
    return `<tr><td style="padding:4px 8px;font-size:13px;font-weight:600;color:#374151">${f.label}</td><td style="padding:4px 8px;font-size:13px;color:#1f2937">${val}</td></tr>`;
  }).join('');

  const dialog = document.createElement('div');
  dialog.id = 'vf-confirm-dialog';
  dialog.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:10001;display:flex;align-items:center;justify-content:center;padding:16px';
  dialog.innerHTML = `
    <div style="background:#fff;border-radius:14px;padding:24px;max-width:440px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,0.3);max-height:90vh;overflow-y:auto">
      <div style="text-align:center;margin-bottom:16px">
        <div style="font-size:36px;margin-bottom:8px">📋</div>
        <h3 style="font-size:18px;font-weight:700;color:#1f2937;margin-bottom:4px">Verify your details</h3>
        <p style="font-size:14px;color:#6b7280">Do you want to submit <strong>${state.schema?.form_name || 'the form'}</strong>?</p>
      </div>
      <table style="width:100%;border-collapse:collapse;margin-bottom:20px;background:#f9fafb;border-radius:8px;overflow:hidden">
        <tbody>${summaryRows}</tbody>
      </table>
      <div style="display:flex;gap:10px;justify-content:center">
        <button onclick="confirmSubmit()" style="padding:10px 28px;background:#4f46e5;color:#fff;border:none;border-radius:8px;font-size:15px;font-weight:600;cursor:pointer">✅ Yes, Submit</button>
        <button onclick="document.getElementById('vf-confirm-dialog').remove()" style="padding:10px 20px;background:#f3f4f6;color:#374151;border:1px solid #e5e7eb;border-radius:8px;font-size:15px;cursor:pointer">✏️ Edit</button>
      </div>
    </div>`;
  document.body.appendChild(dialog);
}

window.confirmSubmit = async function() {
  document.getElementById('vf-confirm-dialog')?.remove();
  await doSubmit();
};

// ---------------------------------------------------------------------------
// Past submissions
// ---------------------------------------------------------------------------
async function loadPastSubmissions() {
  try {
    const data = await api('/api/user-forms/my');
    renderPastSubmissions(data || []);
  } catch (e) { /* optional */ }
}

function renderPastSubmissions(submissions) {
  const panel = document.getElementById('vf-past-submissions');
  if (!panel) return;
  if (!submissions.length) {
    panel.innerHTML = '<p style="color:#9ca3af;font-size:13px;text-align:center;padding:16px">No submissions yet</p>';
    return;
  }
  panel.innerHTML = submissions.slice().reverse().map(s => `
    <div style="border:1px solid #e5e7eb;border-radius:8px;padding:12px;margin-bottom:8px;background:#f9fafb">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
        <span style="font-size:13px;font-weight:700;color:#1f2937">${s.form_name || s.name || 'Submission'}</span>
        <span style="font-size:11px;color:#9ca3af">${s.submitted_at ? new Date(s.submitted_at).toLocaleString() : ''}</span>
      </div>
      <div style="font-size:12px;color:#6b7280">${Object.entries(s)
        .filter(([k]) => !['submitted_at','form_name'].includes(k) && s[k])
        .map(([k,v]) => `<span style="margin-right:8px"><b>${k}:</b> ${v}</span>`).join('')}</div>
    </div>`).join('');
}

window.togglePastSubmissions = async function() {
  const wrap = document.getElementById('vf-past-submissions-wrap');
  if (!wrap) return;
  const visible = wrap.style.display !== 'none';
  wrap.style.display = visible ? 'none' : 'block';
  if (!visible) await loadPastSubmissions();
};

window.toggleSavedForms = async function() {
  const wrap = document.getElementById('vf-saved-forms-wrap');
  if (!wrap) return;
  const visible = wrap.style.display !== 'none';
  wrap.style.display = visible ? 'none' : 'block';
  if (!visible) await loadSavedForms();
};

async function loadSavedForms() {
  const panel = document.getElementById('vf-saved-forms-list');
  if (!panel) return;
  try {
    const data = await api('/api/saved-forms');
    const forms = data.forms || [];
    if (!forms.length) {
      panel.innerHTML = '<p style="color:#9ca3af;font-size:13px;text-align:center;padding:8px">No saved forms yet</p>';
      return;
    }
    panel.innerHTML = forms.slice().reverse().map(f => `
      <div style="border:1px solid #e5e7eb;border-radius:8px;padding:12px;margin-bottom:8px;background:#f9fafb">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
          <span style="font-size:14px;font-weight:700;color:#1f2937">${f.form_name || 'Untitled'}</span>
          <span style="font-size:11px;color:#9ca3af">${f.fields?.length || 0} fields</span>
        </div>
        <div style="font-size:12px;color:#6b7280;margin-bottom:8px">${(f.fields||[]).map(x=>x.label).join(', ')}</div>
        <div style="display:flex;gap:6px">
          <button onclick="loadSavedForm(${JSON.stringify(f).replace(/"/g,'&quot;')})"
            style="padding:4px 12px;background:#4f46e5;color:#fff;border:none;border-radius:6px;font-size:12px;cursor:pointer">Edit</button>
          <button onclick="loadSavedFormFill(${JSON.stringify(f).replace(/"/g,'&quot;')})"
            style="padding:4px 12px;background:#059669;color:#fff;border:none;border-radius:6px;font-size:12px;cursor:pointer">Fill</button>
        </div>
      </div>`).join('');
  } catch (e) {
    if (panel) panel.innerHTML = '<p style="color:#dc2626;font-size:13px">Could not load forms</p>';
  }
}

window.loadSavedForm = function(schema) {
  state.schema = schema;
  state._lastSchemaId = null; // force formData reset
  document.getElementById('form-title').value = schema.form_name || 'My Form';
  const webhookEl = document.getElementById('widget-webhook-url');
  if (webhookEl) webhookEl.value = schema.webhook_url || '';
  renderBuilderFields();
  document.getElementById('vf-saved-forms-wrap').style.display = 'none';
  setMode('create');
  setTab('builder');
  msg(`Loaded: ${schema.form_name}`);
};

window.loadSavedFormFill = function(schema) {
  state.schema = schema;
  state._lastSchemaId = null;
  document.getElementById('vf-saved-forms-wrap').style.display = 'none';
  setMode('fill');
  msg(`Filling: ${schema.form_name}`);
};

// ---------------------------------------------------------------------------
// Submit
// ---------------------------------------------------------------------------
window.submitForm = async function() {
  // Called from button — show confirmation first if all required filled
  if (!state.schema) { msg('No form loaded', 'error'); return; }
  const allRequiredFilled = state.schema.fields
    .filter(f => f.required)
    .every(f => state.formData[f.id]?.toString().trim());
  if (allRequiredFilled) {
    showSubmitConfirmation();
  } else {
    await doSubmit(); // will show validation errors
  }
};

async function doSubmit() {
  if (!state.schema) { msg('No form loaded', 'error'); return; }
  let valid = true;
  for (const f of state.schema.fields) {
    if (f.required && !state.formData[f.id]?.toString().trim()) {
      const el = document.getElementById(`err-${f.id}`);
      if (el) { el.textContent = `${f.label} is required`; el.classList.add('show'); }
      valid = false;
    }
  }
  if (!valid) { msg('Fill all required fields first', 'error'); return; }

  const fieldValues = Object.entries(state.formData)
    .filter(([, v]) => v?.toString().trim())
    .map(([fieldId, value]) => ({
      field_id: fieldId,
      value: value.toString(),
      confidence_score: 1.0,
    }));

  const payload = {
    form_id: state.schema.form_id || state._lastSchemaId || '00000000-0000-0000-0000-000000000000',
    field_values: fieldValues,
  };

  try {
    const resp = await fetch(`${BACKEND}/api/user-forms/submit`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    });
    const data = await resp.json();

    // Show result in fill panel
    const result = document.getElementById('fill-result');
    const json = document.getElementById('fill-result-json');
    if (result) result.style.display = 'block';
    if (json) json.textContent = JSON.stringify(data.saved, null, 2);

    msg('✅ Form submitted!', 'success');
    setStatus('Form submitted! View past submissions below.');

    // Fire webhook via backend proxy (avoids CORS)
    const webhookUrl = state.schema?.webhook_url || document.getElementById('field-__webhook_url__')?.value.trim();
    if (webhookUrl) {
      fetch(`${BACKEND}/api/webhook-proxy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ webhook_url: webhookUrl, data: data.saved || payload }),
      }).then(r => r.json()).then(r => console.log('Webhook:', r.status, r.ok))
        .catch(e => console.warn('Webhook proxy failed:', e.message));
    }

    // Refresh past submissions panel if open
    const wrap = document.getElementById('vf-past-submissions-wrap');
    if (wrap && wrap.style.display !== 'none') await loadPastSubmissions();

  } catch (e) {
    msg('Submit failed: ' + e.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', async () => {
  // Inject global mic button + status bar
  const micBar = document.createElement('div');
  micBar.id = 'vf-mic-bar';
  micBar.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:9999;background:#1e1b4b;display:flex;align-items:center;gap:12px;padding:10px 20px;box-shadow:0 -2px 12px rgba(0,0,0,0.2)';
  micBar.innerHTML = `
    <button id="vf-global-mic" onclick="toggleGlobalMic()"
      style="width:48px;height:48px;border-radius:50%;border:none;background:#4f46e5;color:#fff;font-size:22px;cursor:pointer;flex-shrink:0;transition:all 0.2s">🎤</button>
    <div style="flex:1">
      <div id="vf-mic-status" style="color:#c7d2fe;font-size:13px">Click 🎤 to speak</div>
      <div id="vf-transcript" style="color:#818cf8;font-size:12px;font-style:italic;margin-top:2px"></div>
    </div>
    <button onclick="toggleSavedForms()" title="Saved forms"
      style="padding:6px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:transparent;color:#c7d2fe;font-size:12px;cursor:pointer;white-space:nowrap">📂 Forms</button>
    <button onclick="togglePastSubmissions()" title="View past submissions"
      style="padding:6px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:transparent;color:#c7d2fe;font-size:12px;cursor:pointer;white-space:nowrap">📋 History</button>`;
  document.body.appendChild(micBar);

  // Add recording style
  const style = document.createElement('style');
  style.textContent = `
    #vf-global-mic.recording{background:#dc2626!important;animation:vf-pulse 1s infinite}
    @keyframes vf-pulse{0%,100%{box-shadow:0 0 0 0 rgba(220,38,38,0.4)}50%{box-shadow:0 0 0 10px rgba(220,38,38,0)}}
    .vf-active-field{border:2px solid #4f46e5!important;border-radius:10px;padding:12px;background:#f5f3ff}
    .vf-msg-info{background:#4f46e5;color:#fff}
    .vf-msg-error{background:#dc2626;color:#fff}
    .vf-msg-success{background:#059669;color:#fff}
    body{padding-bottom:80px}`;
  document.head.appendChild(style);

  // Message div
  const msgEl = document.createElement('div');
  msgEl.id = 'vf-message';
  msgEl.style.cssText = 'position:fixed;top:16px;right:16px;z-index:10000;padding:10px 16px;border-radius:8px;font-size:14px;font-weight:600;display:none;max-width:320px';
  document.body.appendChild(msgEl);

  // Past submissions panel
  const subWrap = document.createElement('div');
  subWrap.id = 'vf-past-submissions-wrap';
  subWrap.style.cssText = 'position:fixed;bottom:80px;right:16px;z-index:9998;width:380px;max-height:400px;overflow-y:auto;background:#fff;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,0.15);padding:16px;display:none';
  subWrap.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="font-size:15px;font-weight:700;color:#1f2937">Past Submissions</h3>
      <button onclick="document.getElementById('vf-past-submissions-wrap').style.display='none'"
        style="border:none;background:none;font-size:18px;cursor:pointer;color:#6b7280">✕</button>
    </div>
    <div id="vf-past-submissions"><p style="color:#9ca3af;font-size:13px;text-align:center">Loading…</p></div>`;
  document.body.appendChild(subWrap);

  // Saved forms panel
  const formsWrap = document.createElement('div');
  formsWrap.id = 'vf-saved-forms-wrap';
  formsWrap.style.cssText = 'position:fixed;bottom:80px;left:16px;z-index:9998;width:360px;max-height:420px;overflow-y:auto;background:#fff;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,0.15);padding:16px;display:none';
  formsWrap.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="font-size:15px;font-weight:700;color:#1f2937">📂 Saved Forms</h3>
      <button onclick="document.getElementById('vf-saved-forms-wrap').style.display='none'"
        style="border:none;background:none;font-size:18px;cursor:pointer;color:#6b7280">✕</button>
    </div>
    <div id="vf-saved-forms-list"><p style="color:#9ca3af;font-size:13px;text-align:center">Loading…</p></div>`;
  document.body.appendChild(formsWrap);

  await loadTemplates();
  setMode('create');
  setTab('templates');
});

