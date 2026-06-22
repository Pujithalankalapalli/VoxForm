(function () {
  'use strict';

  // Find this script tag by src containing 'voxform.js'
  var scripts = document.querySelectorAll('script[src*="voxform.js"]');
  var script = scripts[scripts.length - 1];

  if (!script) {
    console.error('VoxForm: could not locate script tag');
    return;
  }

  var formId = script.getAttribute('data-form-id');
  var scriptHost = '';
  try {
    scriptHost = new URL(script.src, window.location.href).origin;
  } catch (_) {
    scriptHost = '';
  }
  var host = script.getAttribute('data-host') || scriptHost || window.location.origin;

  if (!formId) {
    console.error('VoxForm: data-form-id is required. Usage: <script src="/static/voxform.js" data-form-id="FORM_ID"><\/script>');
    return;
  }

  var iframe = document.createElement('iframe');
  // Use /embed-form — a backend-only route that never gets intercepted by the React SPA
  iframe.src = host + '/embed-form?form_id=' + encodeURIComponent(formId);
  iframe.style.cssText = [
    'width:100%',
    'height:650px',
    'border:none',
    'border-radius:12px',
    'display:block',
    'box-shadow:0 4px 24px rgba(0,0,0,0.08)',
  ].join(';');
  iframe.setAttribute('allowtransparency', 'true');
  iframe.setAttribute('title', 'VoxForm');
  iframe.setAttribute('loading', 'lazy');
  iframe.setAttribute('allow', 'microphone');

  if (script.parentNode) {
    script.parentNode.insertBefore(iframe, script.nextSibling);
  } else {
    document.body.appendChild(iframe);
  }
})();
