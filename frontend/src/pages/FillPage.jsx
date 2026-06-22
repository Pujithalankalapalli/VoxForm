import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { apiRequest } from "../services/api";
import { useAuth } from "../AuthContext";

function normalizeSchema(input) {
  if (!input) return null;

  const fields = Array.isArray(input.fields)
    ? input.fields.map((field) => ({
        id: field.id || field.field_id || field.name || "field",
        label: field.label || field.field_name || field.name || "Field",
        type: field.type || field.field_type || "text",
        required: Boolean(field.required),
        options: Array.isArray(field.options) ? field.options : null,
        prompt: field.prompt || field.voice_prompt || "",
        validation: field.validation || field.validation_rules || {},
        grid_span: field.grid_span || 1,
        section: field.section || "Main",
      }))
    : [];

  return {
    db_id: input.db_id || null,
    form_id: input.form_id || input.id || null,
    form_name: input.form_name || input.name || "Form",
    webhook_url: input.webhook_url || "",
    fields,
    is_draft: Boolean(input.is_draft),
  };
}

function getValueForField(value) {
  if (Array.isArray(value)) return value.join(", ");
  return value ?? "";
}

function parseDraftFieldValue(value) {
  if (Array.isArray(value)) return value;
  return value ?? "";
}

function speak(text) {
  if (!window.speechSynthesis || !text) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 1.05;
  utterance.pitch = 1.0;
  window.speechSynthesis.speak(utterance);
}

// Wait until TTS has fully finished speaking before returning.
// This prevents the mic from picking up the spoken question.
function speakAndWait(text) {
  return new Promise((resolve) => {
    if (!window.speechSynthesis || !text) {
      resolve();
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1.05;
    utterance.pitch = 1.0;
    utterance.onend = () => resolve();
    utterance.onerror = () => resolve();
    window.speechSynthesis.speak(utterance);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tokenizeWords(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9@._+-\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function levenshteinDistance(a, b) {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp = Array.from({ length: rows }, () => Array(cols).fill(0));
  for (let i = 0; i < rows; i += 1) dp[i][0] = i;
  for (let j = 0; j < cols; j += 1) dp[0][j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
    }
  }
  return dp[a.length][b.length];
}

const SECTION_RULES = [
  {
    title: "Personal Details",
    match: /\b(name|first\s*name|last\s*name|full\s*name|email|e-mail|phone|mobile|cell|tel|dob|date\s*of\s*birth|birth\s*date|age|gender|sex|salutation)\b/i,
  },
  {
    title: "Address Details",
    match: /\b(address|street|house|flat|city|town|district|state|province|region|country|zip|postal|pin\s*code|pincode|landmark)\b/i,
  },
  {
    title: "Work & Employment",
    match: /\b(company|organisation|organization|employer|job\s*title|designation|position|employee\s*id|emp\s*id|staff\s*id|department|division|team|manager|supervisor|reporting|work\s*email|office)\b/i,
  },
  {
    title: "Date & Schedule",
    match: /\b(date|time|from\s*date|to\s*date|start\s*date|end\s*date|duration|schedule|appointment|booking|deadline|due\s*date|leave\s*date)\b/i,
  },
  {
    title: "Additional Information",
    match: /.*/,
  },
];

export default function FillPage() {
  const { token } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [schema, setSchema] = useState(null);
  const [formData, setFormData] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [reviewOpen, setReviewOpen] = useState(false);
  const [voiceMode, setVoiceMode] = useState("oneshot");
  const [voiceStatus, setVoiceStatus] = useState("Choose a mode and press Start.");
  const [voiceTranscript, setVoiceTranscript] = useState("");
  const [liveCaption, setLiveCaption] = useState("");
  const [activePrompt, setActivePrompt] = useState("");
  const [isRecording, setIsRecording] = useState(false);
  const [voiceSession, setVoiceSession] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [progress, setProgress] = useState(0);

  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const formDataRef = useRef({});
  const fieldConfidenceRef = useRef({});
  const voiceMetricsRef = useRef({
    field_attempts: 0,
    field_success: 0,
    bulk_attempts: 0,
    bulk_success_fields: 0,
    validation_failures: 0,
    audio_failures: 0,
    transcription_word_edits: 0,
    transcription_reference_words: 0,
  });
  const autoDraftTimerRef = useRef(null);
  const lastDraftSnapshotRef = useRef("");
  const wsRef = useRef(null);
  const stopRequestedRef = useRef(false);

  const formId = searchParams.get("form_id");
  const draftId = searchParams.get("draft");

  useEffect(() => {
    let active = true;

    async function loadSchema() {
      setLoading(true);
      setError("");

      const selectedFormId = formId || localStorage.getItem("selected_form_id");
      if (formId) localStorage.setItem("selected_form_id", formId);

      try {
        let loaded = null;
        if (selectedFormId) {
          const response = await apiRequest(`/api/forms/${selectedFormId}`, { token });
          loaded = normalizeSchema(response);
        } else {
          loaded = normalizeSchema(JSON.parse(localStorage.getItem("vf_current_schema") || "null"));
        }

        if (!loaded?.fields?.length) throw new Error("No form loaded. Choose one from My Forms.");
        if (!active) return;

        setSchema(loaded);
        setFormData({});
        fieldConfidenceRef.current = {};
        voiceMetricsRef.current = {
          field_attempts: 0,
          field_success: 0,
          bulk_attempts: 0,
          bulk_success_fields: 0,
          validation_failures: 0,
          audio_failures: 0,
          transcription_word_edits: 0,
          transcription_reference_words: 0,
        };
        setReviewOpen(false);
        setSubmitted(false);
        setMessage("");
      } catch (err) {
        if (!active) return;
        setSchema(null);
        setError(err.message || "Could not load form");
      } finally {
        if (active) setLoading(false);
      }
    }

    loadSchema();
    return () => {
      active = false;
      clearTimeout(autoDraftTimerRef.current);
      stopRequestedRef.current = true;
      if (recorderRef.current?.state === "recording") recorderRef.current.stop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      wsRef.current?.close();
    };
  }, [formId, token]);

  useEffect(() => {
    if (!schema?.form_id || !draftId) return;

    let active = true;
    async function restoreDraft() {
      try {
        const draft = await apiRequest(`/user-forms/drafts/${draftId}`, { token });
        if (!active) return;

        const restored = {};
        for (const item of draft.field_values || []) {
          restored[item.field_id] = parseDraftFieldValue(item.value);
        }

        if (Object.keys(restored).length > 0) {
          setFormData((current) => ({ ...current, ...restored }));
          setMessage("Draft restored.");
        }
      } catch {
        if (active) setMessage("Draft could not be restored.");
      }
    }

    restoreDraft();
    return () => {
      active = false;
    };
  }, [draftId, schema?.form_id, token]);

  useEffect(() => {
    formDataRef.current = formData;
  }, [formData]);

  useEffect(() => {
    if (!schema) {
      setProgress(0);
      return;
    }
    const filled = schema.fields.filter((field) => getValueForField(formData[field.id]).toString().trim()).length;
    setProgress(schema.fields.length ? Math.round((filled / schema.fields.length) * 100) : 0);
  }, [formData, schema]);

  useEffect(() => {
    if (!schema?.form_id || submitted) return undefined;
    clearTimeout(autoDraftTimerRef.current);
    autoDraftTimerRef.current = setTimeout(() => void saveDraft(), 1500);
    return () => clearTimeout(autoDraftTimerRef.current);
  }, [formData, schema, submitted]);

  const visibleFields = useMemo(() => schema?.fields || [], [schema]);

  const groupedVisibleSections = useMemo(() => {
    const fields = visibleFields || [];
    if (fields.length === 0) return [];

    const declared = Array.isArray(schema?.sections)
      ? schema.sections.map((section) => String(section || "").trim()).filter(Boolean)
      : [];

    const hasManualLayout = declared.length > 0 || fields.some((field) => String(field?.section || "").trim());
    if (hasManualLayout) {
      const ordered = [];
      const seen = new Set();
      const addUnique = (name) => {
        const trimmed = String(name || "").trim();
        if (!trimmed || seen.has(trimmed)) return;
        seen.add(trimmed);
        ordered.push(trimmed);
      };

      declared.forEach(addUnique);
      fields.forEach((field) => addUnique(field.section || "Main"));
      if (!ordered.length) addUnique("Main");

      return ordered.map((title) => ({
        title,
        fields: fields.filter((field) => (field.section || ordered[0] || "Main") === title),
      }));
    }

    const assigned = new Set();
    const autoSections = [];
    SECTION_RULES.forEach((rule) => {
      const matched = fields.filter((field, index) => !assigned.has(index) && rule.match.test(String(field.label || "")));
      if (matched.length > 0) {
        matched.forEach((field) => assigned.add(fields.indexOf(field)));
        autoSections.push({ title: rule.title, fields: matched });
      }
    });
    return autoSections;
  }, [schema?.sections, visibleFields]);

  function updateFieldValue(fieldId, value) {
    setFormData((current) => ({ ...current, [fieldId]: value }));
  }

  function updateCheckboxField(fieldId, option, checked) {
    setFormData((current) => {
      const existing = Array.isArray(current[fieldId]) ? current[fieldId] : String(current[fieldId] || "").split(", ").filter(Boolean);
      const next = checked ? [...new Set([...existing, option])] : existing.filter((item) => item !== option);
      return { ...current, [fieldId]: next };
    });
  }

  function getMissingRequiredFields(sourceData = formDataRef.current) {
    return visibleFields.filter((field) => field.required && !getValueForField(sourceData[field.id]).toString().trim());
  }

  function getMissingFields(sourceData = formDataRef.current) {
    return visibleFields.filter((field) => !getValueForField(sourceData[field.id]).toString().trim());
  }

  function buildSubmissionPayload(isDraft = false) {
    const fieldValues = visibleFields
      .map((field) => {
        const value = getValueForField(formData[field.id]).toString().trim();
        if (!value) return null;
        return {
          field_id: field.id,
          value,
          confidence_score: fieldConfidenceRef.current[field.id] ?? 1.0,
        };
      })
      .filter(Boolean);

    const metrics = { ...voiceMetricsRef.current };
    let submissionMode = "typing";
    if (metrics.bulk_attempts > 0 && metrics.field_attempts > 0) submissionMode = "hybrid";
    else if (metrics.bulk_attempts > 0) submissionMode = "voice";
    else if (metrics.field_attempts > 0) submissionMode = "hybrid";

    return {
      form_id: schema?.form_id,
      is_draft: isDraft,
      submission_mode: submissionMode,
      field_values: fieldValues,
      voice_metrics: metrics,
    };
  }

  async function saveDraft() {
    if (!schema?.form_id || submitted) return;

    const payload = buildSubmissionPayload(true);
    const snapshot = JSON.stringify(payload.field_values);
    if (!payload.field_values.length || snapshot === lastDraftSnapshotRef.current) return;

    try {
      const response = await apiRequest("/user-forms/submit", { method: "POST", body: payload, token });
      lastDraftSnapshotRef.current = snapshot;
      if (response?.response_id) localStorage.setItem("draft_response_id", response.response_id);
    } catch {
      // Keep draft save silent.
    }
  }

  async function submitForm() {
    if (!schema?.form_id) {
      setError("Form not loaded correctly. Reload and try again.");
      return;
    }

    const missingRequired = visibleFields.filter((field) => field.required && !getValueForField(formData[field.id]).toString().trim());
    if (missingRequired.length > 0) {
      setError(`Please fill ${missingRequired.map((field) => field.label).join(", ")} before submitting.`);
      setReviewOpen(false);
      return;
    }

    setSubmitting(true);
    setError("");
    setMessage("");

    try {
      const payload = buildSubmissionPayload(false);
      const response = await apiRequest("/user-forms/submit", {
        method: "POST",
        body: payload,
        token,
      });

      setSubmitted(true);
      setReviewOpen(false);
      clearTimeout(autoDraftTimerRef.current);
      localStorage.removeItem("draft_response_id");
      setMessage("Form submitted successfully.");

      if (response?.response_id) navigate("/submissions");
    } catch (err) {
      if (String(err.message || "").includes("401")) {
        navigate("/login?next=/fill");
        return;
      }
      setError(err.message || "Submit failed");
    } finally {
      setSubmitting(false);
    }
  }

  function wsUrl() {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${window.location.host}/ws/transcribe`;
  }

  async function blobToBase64(blob) {
    const arrayBuffer = await blob.arrayBuffer();
    let binary = "";
    const bytes = new Uint8Array(arrayBuffer);
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function connectCaptionSocket() {
    // Caption socket is no longer used — chunks are accumulated and sent
    // directly via sendCaptionChunk once enough audio has built up.
    // Keep wsRef as null so sendCaptionChunk manages its own state.
    wsRef.current = null;
  }

  // Accumulate caption chunks and send to Groq Whisper only when ≥6s of audio
  // has built up. Groq rejects audio shorter than ~2s with a 400 error.
  const captionChunksRef = useRef([]);
  const captionChunkDurationRef = useRef(0); // ms of audio accumulated
  const CAPTION_MIN_MS = 6000; // send every 6 seconds of audio — avoids 400 errors

  async function sendCaptionChunk(blob, field) {
    if (!blob || blob.size === 0) return;

    // Accumulate chunks
    captionChunksRef.current.push(blob);
    captionChunkDurationRef.current += 800; // each MediaRecorder timeslice ≈ 800ms

    // Only send once we have enough audio
    if (captionChunkDurationRef.current < CAPTION_MIN_MS) return;

    // Grab accumulated chunks and reset
    const accumulated = captionChunksRef.current.slice();
    captionChunksRef.current = [];
    captionChunkDurationRef.current = 0;

    try {
      const combinedBlob = new Blob(accumulated, { type: blob.type || "audio/webm" });
      if (combinedBlob.size < 6000) return; // still too small — skip silently

      const audioBase64 = await blobToBase64(combinedBlob);

      // Send directly to the backend WebSocket transcription endpoint
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/transcribe`);

      ws.onopen = () => {
        ws.send(JSON.stringify({
          type: "transcribe",
          audio_base64: audioBase64,
          filename: "caption_chunk.webm",
          field_type: field?.type || "text",
          field_label: field?.label || "",
        }));
      };

      ws.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data || "{}");
          if (payload.type === "transcript" && payload.transcript) {
            setLiveCaption(payload.transcript);
          }
        } catch { /* ignore */ }
        ws.close();
      };

      ws.onerror = () => ws.close(); // silent — captions are best-effort
    } catch {
      // Never interrupt the fill flow for caption errors
    }
  }

  async function recordWithVAD({ field, maxMs = 45000, autoStopOnSilence = true }) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        noiseSuppression: true,
        echoCancellation: true,
        autoGainControl: true,
      },
    });
    streamRef.current = stream;
    chunksRef.current = [];

    connectCaptionSocket();

    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
    const recorder = new MediaRecorder(stream, { mimeType });
    recorderRef.current = recorder;

    return await new Promise((resolve) => {
      let ended = false;
      let vadTimer = null;
      let silenceTimeout = null;
      let hardTimeout = null;
      let audioContext = null;

      const cleanup = () => {
        if (ended) return;
        ended = true;
        if (vadTimer) window.clearInterval(vadTimer);
        if (silenceTimeout) window.clearTimeout(silenceTimeout);
        if (hardTimeout) window.clearTimeout(hardTimeout);
        try {
          audioContext?.close();
        } catch {
          // Ignore.
        }
      };

      recorder.ondataavailable = async (event) => {
        if (event.data?.size > 0) {
          chunksRef.current.push(event.data);
          await sendCaptionChunk(event.data, field);
        }
      };

      recorder.onstop = () => {
        cleanup();
        stream.getTracks().forEach((track) => track.stop());
        wsRef.current?.close();
        wsRef.current = null;
        // Reset caption accumulators for next recording session
        captionChunksRef.current = [];
        captionChunkDurationRef.current = 0;
        resolve(new Blob(chunksRef.current, { type: mimeType }));
      };

      recorder.start(800);

      if (autoStopOnSilence) {
        audioContext = new AudioContext();
        const source = audioContext.createMediaStreamSource(stream);
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        const buffer = new Float32Array(analyser.fftSize);
        let heardSpeech = false;
        // Require speech to be detected for at least 300ms before starting silence countdown
        let speechFrames = 0;
        const SPEECH_FRAMES_REQUIRED = 3; // 3 × 100ms = 300ms of real speech

        vadTimer = window.setInterval(() => {
          if (stopRequestedRef.current) {
            if (recorder.state === "recording") recorder.stop();
            return;
          }

          analyser.getFloatTimeDomainData(buffer);
          const rms = Math.sqrt(buffer.reduce((sum, value) => sum + value * value, 0) / buffer.length);

          // Raised threshold: 0.025 filters out more background noise
          if (rms > 0.025) {
            speechFrames += 1;
            if (speechFrames >= SPEECH_FRAMES_REQUIRED) {
              heardSpeech = true;
            }
            if (silenceTimeout) {
              window.clearTimeout(silenceTimeout);
              silenceTimeout = null;
            }
          } else {
            // Reset speech frame counter on silence
            speechFrames = 0;
            if (heardSpeech && !silenceTimeout) {
              // 2500ms silence after confirmed speech — gives time to finish sentence
              silenceTimeout = window.setTimeout(() => {
                if (recorder.state === "recording") recorder.stop();
              }, 2500);
            }
          }
        }, 100);
      }

      hardTimeout = window.setTimeout(() => {
        if (recorder.state === "recording") recorder.stop();
      }, maxMs);
    });
  }

  async function processFieldVoice(field, blob) {
    voiceMetricsRef.current.field_attempts += 1;

    const payload = new FormData();
    payload.append("audio_stream", blob, "field.webm");
    payload.append("form_id", schema?.form_id || "voxform-ui");
    payload.append("field_id", field.id);
    payload.append("field_label", field.label || "");
    payload.append("field_type", field.type || "text");
    if (field.options?.length) payload.append("field_options", JSON.stringify(field.options));
    if (field.validation && typeof field.validation === "object") payload.append("field_validation", JSON.stringify(field.validation));

    const response = await fetch("/api/voice-input", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: payload,
    });

    const data = await response.json();
    const transcript = data.transcript || "";
    setVoiceTranscript(transcript);

    if (!response.ok) {
      voiceMetricsRef.current.audio_failures += 1;
      throw new Error(data?.detail || "Voice fill failed");
    }
    if (data.validation_error) {
      voiceMetricsRef.current.validation_failures += 1;
      const err = new Error(data.validation_error);
      err.clarification = data.clarification_prompt || data.validation_error;
      throw err;
    }

    if (data.mapped_value) {
      const confidence = Number(data.confidence || 0) || 1.0;
      // Reject very low confidence extractions — likely a misheard answer
      if (confidence < 0.25) {
        voiceMetricsRef.current.validation_failures += 1;
        const fallback = data.clarification_prompt || `I wasn't sure about that answer. Please repeat your answer for ${field.label}.`;
        const err = new Error(fallback);
        err.clarification = fallback;
        throw err;
      }
      updateFieldValue(field.id, data.mapped_value);
      fieldConfidenceRef.current[field.id] = confidence;
      voiceMetricsRef.current.field_success += 1;
      const refTokens = tokenizeWords(data.mapped_value);
      const hypTokens = tokenizeWords(transcript);
      if (refTokens.length > 0) {
        voiceMetricsRef.current.transcription_reference_words += refTokens.length;
        voiceMetricsRef.current.transcription_word_edits += levenshteinDistance(hypTokens, refTokens);
      }
      setMessage(`${field.label} filled from voice.`);
      return { clarification_prompt: data.clarification_prompt || "" };
    } else {
      voiceMetricsRef.current.validation_failures += 1;
      const fallback = data.clarification_prompt || `Could not extract value for ${field.label}. Please repeat your answer for ${field.label}.`;
      const err = new Error(fallback);
      err.clarification = fallback;
      throw err;
    }
  }

  async function processBulkVoice(blob) {
    voiceMetricsRef.current.bulk_attempts += 1;

    const unfilled = visibleFields.filter((field) => !getValueForField(formData[field.id]).toString().trim());
    const targetFields = unfilled.length > 0 ? unfilled : visibleFields;

    const payload = new FormData();
    payload.append("audio_stream", blob, "bulk.webm");
    payload.append("form_id", schema?.form_id || "voxform-ui");
    payload.append(
      "fields_json",
      JSON.stringify(
        targetFields.map((field) => ({
          selector: field.id,
          id: field.id,
          label: field.label,
          type: field.type,
          options: field.options,
          validation: field.validation,
        })),
      ),
    );

    const response = await fetch("/api/voice-bulk", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: payload,
    });

    const result = await response.json();
    setVoiceTranscript(result.transcript || "");

    if (!response.ok) throw new Error(result?.detail || "Bulk voice fill failed");

    const nextValues = result.values || {};
    let filled = 0;

    // Fill ALL valid fields — don't stop on first error
    targetFields.forEach((field) => {
      const value = nextValues[field.id];
      if (value && !(result.validation_errors || {})[field.id]) {
        updateFieldValue(field.id, value);
        const refTokens = tokenizeWords(value);
        const hypTokens = tokenizeWords(result.transcript || "");
        if (refTokens.length > 0) {
          voiceMetricsRef.current.transcription_reference_words += refTokens.length;
          voiceMetricsRef.current.transcription_word_edits += levenshteinDistance(hypTokens, refTokens);
        }
        filled += 1;
      }
    });

    voiceMetricsRef.current.bulk_success_fields += filled;
    if (filled > 0) setMessage(`Filled ${filled} field${filled === 1 ? "" : "s"} from voice.`);

    // Report validation errors but don't throw — let the flow continue
    const errorCount = Object.keys(result.validation_errors || {}).length;
    if (errorCount > 0) {
      voiceMetricsRef.current.validation_failures += errorCount;
      // Only throw if NO fields were filled at all
      if (filled === 0) {
        const clarificationMap = result.clarification_messages || {};
        const firstClarification = Object.values(clarificationMap)[0];
        const firstError = Object.values(result.validation_errors)[0];
        const err = new Error(firstClarification || firstError || "Could not extract valid answers.");
        err.clarification = err.message;
        throw err;
      }
    }
  }

  async function runOneGoFlow() {
    setVoiceSession("oneshot");
    stopRequestedRef.current = false;
    setVoiceStatus("One Go: speak all answers in one shot.");
    setLiveCaption("");
    setActivePrompt("");
    setIsRecording(true);

    try {
      const blob = await recordWithVAD({ field: null, maxMs: 90000, autoStopOnSilence: true });
      setIsRecording(false);
      if (stopRequestedRef.current) {
        setVoiceStatus("Voice stopped.");
        return;
      }

      setVoiceStatus("Processing one-go response...");
      await processBulkVoice(blob);
      setVoiceStatus("One Go complete.");

      const missingFields = getMissingFields();
      if (missingFields.length === 0) {
        setVoiceStatus("All fields are filled. Please review and submit.");
        speak("All fields are filled. Please review and submit.");
        setReviewOpen(true);
      }
    } catch (err) {
      setError(err.message || "One Go failed");
      setVoiceStatus("One Go failed.");
    } finally {
      setIsRecording(false);
      setVoiceSession("");
      setActivePrompt("");
      wsRef.current?.close();
      wsRef.current = null;
    }
  }

  async function runStepFlow() {
    setVoiceSession("step");
    stopRequestedRef.current = false;
    setLiveCaption("");

    const allFields = visibleFields;
    if (allFields.length === 0) {
      setVoiceStatus("No fields to fill.");
      setVoiceSession("");
      return;
    }

    const localData = { ...formDataRef.current };

    const queue = allFields.filter(
      (field) => !getValueForField(localData[field.id]).toString().trim()
    );

    if (queue.length === 0) {
      setVoiceStatus("All fields already filled.");
      setVoiceSession("");
      return;
    }

    // Open mic ONCE — keep it open for the whole session
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { noiseSuppression: true, echoCancellation: true, autoGainControl: true },
      });
    } catch {
      setError("Microphone access denied.");
      setVoiceSession("");
      return;
    }

    streamRef.current = stream;
    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : "audio/webm";

    // Shared AudioContext for VAD — created once, reused across all fields
    const audioContext = new AudioContext();
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const vadBuffer = new Float32Array(analyser.fftSize);

    try {
      for (let qi = 0; qi < queue.length; qi += 1) {
        if (stopRequestedRef.current) break;

        const field = queue[qi];
        let fieldFilled = false;
        let attempt = 0;

        while (!fieldFilled && attempt < 3 && !stopRequestedRef.current) {
          attempt += 1;

          // Build the question to ask
          const question = attempt === 1
            ? (field.prompt || `Please say your ${field.label}`)
            : `Please repeat your answer for ${field.label}.`;

          // Show question in UI
          setActivePrompt(`${qi + 1}/${queue.length}: ${question}`);
          setVoiceStatus(`Speaking question…`);
          setLiveCaption("");
          setVoiceTranscript("");
          setIsRecording(false);

          // Speak the question — mic is open but we don't record yet
          // We use a separate recorder instance per field so TTS doesn't bleed in
          await speakAndWait(question);

          // Wait for speaker audio to fully clear from the mic
          await sleep(800);

          if (stopRequestedRef.current) break;

          // Now record — user hears the question, sees "🎤 Speak now"
          setVoiceStatus(`🎤 Speak now — ${field.label}`);

          const blob = await recordFieldWithSharedStream({
            stream,
            audioContext,
            analyser,
            vadBuffer,
            mimeType,
            field,
            maxMs: 12000,
          });

          if (stopRequestedRef.current) break;

          setVoiceStatus(`Processing ${field.label}…`);
          setIsRecording(false);

          try {
            await processFieldVoice(field, blob);
            localData[field.id] = formDataRef.current[field.id] || "filled";
            fieldFilled = true;
          } catch (err) {
            const msg = err?.clarification || err?.message || `Could not get ${field.label}. Try again.`;
            setVoiceStatus(msg);
            if (attempt < 3) await sleep(600);
          }
        }

        if (!fieldFilled && !stopRequestedRef.current) {
          setMessage(`Skipped ${field.label}. Fill it manually.`);
        }
      }

      if (!stopRequestedRef.current) {
        const missingRequired = allFields.filter(
          (f) => f.required && !getValueForField(localData[f.id]).toString().trim()
        );
        const missingAll = allFields.filter(
          (f) => !getValueForField(localData[f.id]).toString().trim()
        );

        if (missingRequired.length === 0 && missingAll.length === 0) {
          setVoiceStatus("✅ All fields filled. Review and submit.");
          await speakAndWait("All fields are filled. Please review and submit.");
          setReviewOpen(true);
        } else if (missingRequired.length === 0) {
          setVoiceStatus(`Optional fields remaining: ${missingAll.map((f) => f.label).join(", ")}`);
        } else {
          setVoiceStatus(`Still missing: ${missingRequired.map((f) => f.label).join(", ")}`);
        }
        setActivePrompt("");
      } else {
        setVoiceStatus("Stopped.");
        setActivePrompt("");
      }
    } catch (err) {
      setError(err.message || "Field-by-Field failed");
      setVoiceStatus("Voice fill failed.");
    } finally {
      try { audioContext.close(); } catch { /* ignore */ }
      stream.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setIsRecording(false);
      setVoiceSession("");
      setActivePrompt("");
    }
  }

  // ── Record one field using an already-open mic stream ──────────────────
  // No mic restart overhead. VAD uses the shared AudioContext.
  async function recordFieldWithSharedStream({
    stream, audioContext, analyser, vadBuffer, mimeType, field, maxMs = 12000,
  }) {
    const chunks = [];
    const recorder = new MediaRecorder(stream, { mimeType });
    recorderRef.current = recorder;

    return new Promise((resolve) => {
      let ended = false;
      let vadTimer = null;
      let silenceTimeout = null;
      let hardTimeout = null;
      let heardSpeech = false;
      let speechFrames = 0;

      const finish = () => {
        if (ended) return;
        ended = true;
        if (vadTimer) clearInterval(vadTimer);
        if (silenceTimeout) clearTimeout(silenceTimeout);
        if (hardTimeout) clearTimeout(hardTimeout);
      };

      recorder.ondataavailable = (e) => {
        if (e.data?.size > 0) chunks.push(e.data);
      };

      recorder.onstop = () => {
        finish();
        resolve(new Blob(chunks, { type: mimeType }));
      };

      recorder.start(500);
      setIsRecording(true);

      vadTimer = setInterval(() => {
        if (stopRequestedRef.current) {
          if (recorder.state === "recording") recorder.stop();
          return;
        }

        analyser.getFloatTimeDomainData(vadBuffer);
        const rms = Math.sqrt(
          vadBuffer.reduce((s, v) => s + v * v, 0) / vadBuffer.length
        );

        if (rms > 0.025) {
          speechFrames += 1;
          if (speechFrames >= 3) heardSpeech = true;
          if (silenceTimeout) { clearTimeout(silenceTimeout); silenceTimeout = null; }
        } else {
          speechFrames = 0;
          if (heardSpeech && !silenceTimeout) {
            silenceTimeout = setTimeout(() => {
              if (recorder.state === "recording") recorder.stop();
            }, 2000);
          }
        }
      }, 100);

      hardTimeout = setTimeout(() => {
        if (recorder.state === "recording") recorder.stop();
      }, maxMs);
    });
  }

  function stopVoiceFlow() {
    stopRequestedRef.current = true;
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    setIsRecording(false);
    setVoiceStatus("Stopping voice...");
  }

  function startVoiceFlow() {
    setError("");
    if (voiceMode === "oneshot") {
      void runOneGoFlow();
    } else {
      void runStepFlow();
    }
  }

  if (loading) {
    return (
      <section className="panel">
        <p>Loading form...</p>
      </section>
    );
  }

  if (!schema) {
    return (
      <section className="panel stack">
        <h1>Fill Form</h1>
        <p>{error || "No form selected."}</p>
      </section>
    );
  }

  return (
    <section className="stack">
      <div className="split-head panel">
        <div>
          <h1>Fill Form</h1>
          <p>{schema.form_name}</p>
        </div>
        <div className="cta-row">
          <button type="button" className="ghost-btn" onClick={() => setReviewOpen(true)}>Review</button>
        </div>
      </div>

      <section className="panel stack">
        <div className="split-head" style={{ alignItems: "flex-start" }}>
          <div>
            <h2 style={{ marginBottom: "0.25rem" }}>Voice Fill</h2>
            <p style={{ margin: 0 }}>Choose mode and use one mic at the top.</p>
          </div>
          <div className="cta-row">
            <button type="button" className={`ghost-btn ${voiceMode === "oneshot" ? "active" : ""}`} onClick={() => setVoiceMode("oneshot")} disabled={isRecording || Boolean(voiceSession)}>
              One Go
            </button>
            <button type="button" className={`ghost-btn ${voiceMode === "step" ? "active" : ""}`} onClick={() => setVoiceMode("step")} disabled={isRecording || Boolean(voiceSession)}>
              Field by Field
            </button>
            {!isRecording && !voiceSession ? (
              <button type="button" className="solid-btn" onClick={startVoiceFlow}>🎤 Start</button>
            ) : (
              <button type="button" className="solid-btn" onClick={stopVoiceFlow}>⏹ Stop</button>
            )}
          </div>
        </div>

        <div className="stack" style={{ gap: "0.4rem" }}>
          <strong>{voiceStatus}</strong>
          {activePrompt ? <p>{activePrompt}</p> : null}
          {liveCaption ? <p className="success-text">Live caption: {liveCaption}</p> : null}
          {voiceTranscript ? <p>Last transcript: {voiceTranscript}</p> : null}
        </div>
      </section>

      <div className="panel stack">
        <div className="stack" style={{ gap: "0.5rem" }}>
          <div className="split-head">
            <div>
              <strong>{progress}% complete</strong>
              <p>{schema.fields.length} fields</p>
            </div>
          </div>
          <div className="progress-shell">
            <div className="progress-bar" style={{ width: `${progress}%` }} />
          </div>
        </div>

        {message ? <p className="success-text">{message}</p> : null}
        {error ? <p className="error-text">{error}</p> : null}

        {groupedVisibleSections.map((section) => (
          <section key={section.title} className="form-section">
            <h3 className="form-section-title">{section.title}</h3>
            <div className="form-fields-grid">
              {section.fields.map((field) => {
                const value = formData[field.id];
                const fullWidth = field.grid_span === 2 || ["textarea", "checkbox", "radio"].includes(field.type);

                return (
                  <article key={field.id} className={`fill-field${fullWidth ? " full-width" : ""}`}>
                    <div className="fill-field-label-row">
                      <div className="fill-field-label">
                        {field.label} {field.required ? <span className="req">*</span> : null}
                      </div>
                    </div>

                    {field.type === "textarea" ? (
                      <textarea
                        className="textarea"
                        rows="4"
                        value={getValueForField(value)}
                        onChange={(event) => updateFieldValue(field.id, event.target.value)}
                        placeholder={field.prompt || ""}
                      />
                    ) : field.type === "select" && field.options?.length ? (
                      <select className="select" value={getValueForField(value)} onChange={(event) => updateFieldValue(field.id, event.target.value)}>
                        <option value="">— Select —</option>
                        {field.options.map((option) => (
                          <option key={option} value={option}>{option}</option>
                        ))}
                      </select>
                    ) : field.type === "radio" && field.options?.length ? (
                      <div className="radio-group">
                        {field.options.map((option) => (
                          <label key={option} className="option-label">
                            <input type="radio" name={field.id} checked={getValueForField(value) === option} onChange={() => updateFieldValue(field.id, option)} />
                            {option}
                          </label>
                        ))}
                      </div>
                    ) : field.type === "checkbox" && field.options?.length ? (
                      <div className="checkbox-group">
                        {field.options.map((option) => {
                          const selected = Array.isArray(value) ? value.includes(option) : String(value || "").split(", ").includes(option);
                          return (
                            <label key={option} className="option-label">
                              <input type="checkbox" checked={selected} onChange={(event) => updateCheckboxField(field.id, option, event.target.checked)} />
                              {option}
                            </label>
                          );
                        })}
                      </div>
                    ) : (
                      <input
                        className="input"
                        type={{ email: "email", tel: "tel", number: "number", date: "date" }[field.type] || "text"}
                        value={getValueForField(value)}
                        onChange={(event) => updateFieldValue(field.id, event.target.value)}
                        placeholder={field.prompt || ""}
                      />
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        ))}

        <div className="cta-row">
          <button type="button" className="solid-btn" disabled={submitting} onClick={() => setReviewOpen(true)}>Submit</button>
          <button type="button" className="ghost-btn" onClick={() => setFormData({})}>Clear</button>
        </div>
      </div>

      {reviewOpen ? (
        <section className="panel stack">
          <div className="split-head">
            <div>
              <h2>Review your answers</h2>
              <p>Confirm the values before submitting.</p>
            </div>
            <button type="button" className="ghost-btn" onClick={() => setReviewOpen(false)}>Close</button>
          </div>
          <div className="review-table">
            {visibleFields.map((field) => (
              <div key={field.id} className="review-row">
                <strong>{field.label}</strong>
                <span>{getValueForField(formData[field.id]) || "—"}</span>
              </div>
            ))}
          </div>
          <div className="cta-row">
            <button type="button" className="solid-btn" onClick={() => void submitForm()} disabled={submitting}>
              {submitting ? "Submitting..." : "Confirm & Submit"}
            </button>
            <button type="button" className="ghost-btn" onClick={() => setReviewOpen(false)}>Edit Answers</button>
          </div>
        </section>
      ) : null}
    </section>
  );
}
