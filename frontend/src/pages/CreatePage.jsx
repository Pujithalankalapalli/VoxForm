import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { apiRequest } from "../services/api";
import { useAuth } from "../AuthContext";

const FIELD_TYPES = ["text", "email", "tel", "number", "date", "textarea", "select", "radio", "checkbox"];
const DND_PREFIX = "vf-dnd:";
const DOB_LABEL_PATTERN = /\b(dob|date\s*of\s*birth|birth\s*date)\b/i;
const FIELD_TYPE_LABELS = {
  text: "Short Text",
  email: "Email",
  tel: "Phone",
  number: "Number",
  date: "Date",
  textarea: "Long Text",
  select: "Dropdown",
  radio: "Single Choice",
  checkbox: "Multi Choice",
};

const TYPE_DEFAULTS = {
  text: { label: "Text Field" },
  email: { label: "Email" },
  tel: { label: "Phone" },
  number: { label: "Number" },
  date: { label: "Date" },
  textarea: { label: "Long Text" },
  select: { label: "Dropdown", options: ["Option 1", "Option 2"] },
  radio: { label: "Radio", options: ["Option 1", "Option 2"] },
  checkbox: { label: "Checkbox", options: ["Option 1", "Option 2"] },
};

// All templates are served from the backend (template_service.py).
// No local hardcoded templates — avoids duplicates.

function toId(input) {
  return String(input || "field").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "field";
}

function templateIcon(name) {
  const map = { leave: "🏖️", appointment: "📅", meeting: "🤝", invoice: "🧾", grocery: "🛒", rsvp: "🎉", feedback: "💬", student: "🎓", complaint: "⚠️", bug: "🐛", support: "🎧" };
  const lower = String(name || "").toLowerCase();
  const key = Object.keys(map).find((item) => lower.includes(item));
  return key ? map[key] : "📋";
}

function normalizeField(field, index, defaultSection = "Main") {
  const label = field?.label || field?.field_name || field?.name || `Field ${index + 1}`;
  const type = FIELD_TYPES.includes(field?.type) ? field.type : "text";
  const resolvedSection =
    String((field?.section ?? field?.section_name ?? field?.sectionName ?? defaultSection) || "Main").trim() || "Main";
  return {
    id: field?.id || field?.field_id || field?.name || toId(label),
    label,
    type,
    required: Boolean(field?.required),
    options: Array.isArray(field?.options) ? field.options : null,
    prompt: field?.prompt || field?.voice_prompt || `What is your ${label.toLowerCase()}?`,
    section: resolvedSection,
    grid_span: field?.grid_span || (["textarea", "checkbox", "radio"].includes(type) ? 2 : 1),
    validation:
      (typeof field?.validation === "object" && field.validation)
      || (typeof field?.validation_rules === "object" && field.validation_rules)
      || {},
  };
}

function normalizeTemplate(template) {
  if (!template) return null;
  const sections = Array.isArray(template.sections)
    ? Array.from(new Set(template.sections.map((s) => String(s || "").trim()).filter(Boolean)))
    : [];
  const defaultSection = sections[0] || "Main";
  return {
    id: template.id,
    name: template.name || template.form_name || template.id,
    category: template.category || "forms",
    description: template.description || "",
    fields: Array.isArray(template.fields) ? template.fields.map((field, index) => normalizeField(field, index, defaultSection)) : [],
    sections,
    field_count: Number(template.field_count || (Array.isArray(template.fields) ? template.fields.length : 0)),
  };
}

function normalizeSchema(input) {
  const rawSections = Array.isArray(input?.sections)
    ? input.sections.map((section) => String(section || "").trim()).filter(Boolean)
    : [];
  const defaultSection = rawSections[0] || "Main";
  const fields = Array.isArray(input?.fields)
    ? input.fields.map((field, index) => normalizeField(field, index, defaultSection))
    : [];
  const mergedSections = Array.from(
    new Set([
      ...rawSections,
      ...fields.map((field) => String(field.section || "").trim()).filter(Boolean),
    ]),
  );
  return {
    db_id: input?.db_id || null,
    form_id: input?.form_id || null,
    form_name: input?.form_name || input?.name || "My Form",
    fields,
    webhook_url: input?.webhook_url || "",
    allow_form_delete: Boolean(input?.allow_form_delete),
    is_draft: Boolean(input?.is_draft),
    sections: mergedSections.length ? mergedSections : ["Main"],
  };
}

function uniqueId(label, existingIds) {
  const base = toId(label);
  if (!existingIds.has(base)) return base;
  let index = 2;
  while (existingIds.has(`${base}_${index}`)) index += 1;
  return `${base}_${index}`;
}

function mergeTemplates(backendTemplates) {
  const seen = new Set();
  const result = [];
  backendTemplates.forEach((template) => {
    if (!template?.id || seen.has(template.id)) return;
    seen.add(template.id);
    result.push(normalizeTemplate(template));
  });
  return result.filter(Boolean);
}

function cloneTemplate(template) {
  return normalizeSchema({
    form_name: template.name || "My Form",
    fields: template.fields || [],
    sections: template.sections || [],
  });
}

function makeDragPayload(kind, value) {
  return `${DND_PREFIX}${JSON.stringify({ kind, value })}`;
}

function readDragPayload(event) {
  const raw = event?.dataTransfer?.getData("text/plain") || "";
  if (!raw.startsWith(DND_PREFIX)) {
    return { kind: "", value: raw };
  }
  try {
    const parsed = JSON.parse(raw.slice(DND_PREFIX.length));
    return {
      kind: String(parsed?.kind || ""),
      value: typeof parsed?.value === "string" ? parsed.value : "",
    };
  } catch {
    return { kind: "", value: "" };
  }
}

function toNumberOrNull(value) {
  if (value === "" || value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function getValidationGuide(fieldType, fieldLabel) {
  if (fieldType === "number") {
    return "Set minimum and maximum numeric values.";
  }
  if (fieldType === "date") {
    return DOB_LABEL_PATTERN.test(fieldLabel || "")
      ? "Set date limits and optional age range for DOB fields."
      : "Set earliest and latest allowed dates.";
  }
  if (["text", "textarea"].includes(fieldType)) {
    return "Set character limits and optional regex pattern.";
  }
  if (fieldType === "email") {
    return "Email format is validated automatically. Optionally add length or custom pattern.";
  }
  if (fieldType === "tel") {
    return "Phone format is validated automatically. Optionally add length or custom pattern.";
  }
  if (["select", "radio", "checkbox"].includes(fieldType)) {
    return "Choices are validated against the Options list above.";
  }
  return "No custom validation rules for this field type.";
}

export default function CreatePage() {
  const { token, user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [templates, setTemplates] = useState([]);
  const [selectedTemplate, setSelectedTemplate] = useState("");
  const [templateSearch, setTemplateSearch] = useState("");
  const [templateCategory, setTemplateCategory] = useState("all");
  const [visibleCount, setVisibleCount] = useState(12);
  const templateListRef = useRef(null);
  const [schema, setSchema] = useState(() => normalizeSchema(null));
  const [settingsOpenByField, setSettingsOpenByField] = useState({});
  const [loadingTemplates, setLoadingTemplates] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [activeDropSection, setActiveDropSection] = useState("");
  const dragSourceRef = useRef(null);
  const paletteDragRef = useRef(null);
  const templateDragRef = useRef(null);

  useEffect(() => {
    let active = true;
    async function loadTemplates() {
      setLoadingTemplates(true);
      try {
        const list = await apiRequest("/api/templates", { token });
        if (active) setTemplates(mergeTemplates((list.templates || []).map(normalizeTemplate).filter(Boolean)));
      } catch {
        if (active) setTemplates(mergeTemplates([]));
      } finally {
        if (active) setLoadingTemplates(false);
      }
    }
    loadTemplates();
    return () => { active = false; };
  }, [token]);

  async function loadTemplate(templateId) {
    if (!templateId) return;
    const listTemplate = templates.find((item) => item.id === templateId);
    try {
      const detailed = normalizeTemplate(await apiRequest(`/api/templates/${templateId}`, { token }));
      if (!detailed) return;
      setSelectedTemplate(templateId);
      setSchema((prev) => ({ ...cloneTemplate(detailed), webhook_url: prev.webhook_url, allow_form_delete: prev.allow_form_delete }));
      setMessage(`Template loaded: ${detailed.name}`);
      setError("");
      localStorage.removeItem("selected_form_id");
    } catch {
      if (listTemplate && Array.isArray(listTemplate.fields) && listTemplate.fields.length > 0) {
        setSelectedTemplate(templateId);
        setSchema((prev) => ({ ...cloneTemplate(listTemplate), webhook_url: prev.webhook_url, allow_form_delete: prev.allow_form_delete }));
        setMessage(`Template loaded: ${listTemplate.name}`);
        setError("");
        localStorage.removeItem("selected_form_id");
        return;
      }
      setError("Could not load template details");
    }
  }

  useEffect(() => {
    const templateId = searchParams.get("template_id") || searchParams.get("template");
    if (!templateId) return;
    if (selectedTemplate === templateId) return;
    loadTemplate(templateId);
  }, [searchParams, selectedTemplate, token, templates]);

  useEffect(() => {
    let active = true;
    async function loadEditingForm() {
      const editId = searchParams.get("form_id");
      if (!editId) return;
      try {
        const payload = await apiRequest(`/api/forms/${editId}`, { token });
        if (!active) return;
        setSchema((prev) => ({ ...normalizeSchema(payload), webhook_url: payload.webhook_url || prev.webhook_url, allow_form_delete: typeof payload.allow_form_delete === "boolean" ? payload.allow_form_delete : prev.allow_form_delete }));
      } catch (err) {
        if (active) setError(err.message || "Could not load form for editing");
      }
    }
    loadEditingForm();
    return () => { active = false; };
  }, [searchParams, token]);

  const filteredTemplates = useMemo(() => {
    const q = templateSearch.trim().toLowerCase();
    return templates.filter((template) => {
      const category = (template.category || "forms").toLowerCase();
      const name = (template.name || template.form_name || "").toLowerCase();
      return (templateCategory === "all" || category === templateCategory) && (!q || name.includes(q));
    });
  }, [templateCategory, templateSearch, templates]);

  // Reset visible count when filter/search changes
  useEffect(() => {
    setVisibleCount(12);
  }, [templateCategory, templateSearch]);

  // Scroll-based load-more
  useEffect(() => {
    const el = templateListRef.current;
    if (!el) return;
    function onScroll() {
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 40) {
        setVisibleCount((prev) => prev + 12);
      }
    }
    el.addEventListener("scroll", onScroll);
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  const visibleTemplates = useMemo(
    () => filteredTemplates.slice(0, visibleCount),
    [filteredTemplates, visibleCount],
  );

  const sectionNames = useMemo(() => {
    const names = new Set();
    (schema.sections || []).forEach((section) => names.add(String(section || "").trim()));
    schema.fields.forEach((field) => names.add(String(field.section || "Main").trim() || "Main"));
    if (names.size === 0) {
      names.add("Main");
    }
    return Array.from(names).filter(Boolean);
  }, [schema.fields, schema.sections]);

  const groupedSections = useMemo(
    () =>
      sectionNames.map((sectionName) => ({
        sectionName,
        items: schema.fields
          .map((field, index) => ({ field, index }))
          .filter(({ field }) => (field.section || sectionNames[0] || "Main") === sectionName),
      })),
    [schema.fields, sectionNames],
  );

  const fieldCount = schema.fields.length;

  function patchSchema(updater) {
    setSchema((prev) => (typeof updater === "function" ? updater(prev) : { ...prev, ...updater }));
  }

  function addField(type, insertIndex = schema.fields.length, sectionName = sectionNames[0] || "Main") {
    const config = TYPE_DEFAULTS[type] || TYPE_DEFAULTS.text;
    const existingIds = new Set(schema.fields.map((field) => field.id));
    const label = config.label;
    const id = uniqueId(label, existingIds);
    const newField = normalizeField({ id, label, type, options: config.options || null, section: sectionName }, schema.fields.length);
    patchSchema((prev) => {
      const fields = [...prev.fields];
      fields.splice(insertIndex, 0, newField);
      return { ...prev, fields };
    });
  }

  function updateField(index, patch) {
    patchSchema((prev) => ({ ...prev, fields: prev.fields.map((field, fieldIndex) => (fieldIndex === index ? { ...field, ...patch } : field)) }));
  }

  function removeField(index) {
    patchSchema((prev) => ({ ...prev, fields: prev.fields.filter((_, fieldIndex) => fieldIndex !== index) }));
  }

  function moveField(index, direction) {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= schema.fields.length) return;
    patchSchema((prev) => {
      const fields = [...prev.fields];
      [fields[index], fields[nextIndex]] = [fields[nextIndex], fields[index]];
      return { ...prev, fields };
    });
  }

  function updateFieldPrompt(index, prompt) {
    updateField(index, { prompt });
  }

  function updateFieldType(index, type) {
    updateField(index, {
      type,
      grid_span: ["textarea", "checkbox", "radio"].includes(type) ? 2 : 1,
      options: ["select", "radio", "checkbox"].includes(type) ? (schema.fields[index]?.options || TYPE_DEFAULTS[type]?.options || []) : null,
    });
  }

  function updateFieldSection(index, section) {
    updateField(index, { section });
  }

  function updateFieldRequired(index, required) {
    updateField(index, { required });
  }

  function toggleFieldSpan(index) {
    updateField(index, { grid_span: schema.fields[index]?.grid_span === 2 ? 1 : 2 });
  }

  function updateFieldOptions(index, optionsText) {
    updateField(index, { options: optionsText.split(",").map((value) => value.trim()).filter(Boolean) });
  }

  function updateFieldValidationRule(index, ruleKey, rawValue, { numeric = false } = {}) {
    patchSchema((prev) => {
      const fields = prev.fields.map((field, fieldIndex) => {
        if (fieldIndex !== index) return field;

        const nextValidation = { ...(field.validation || {}) };
        const parsed = numeric ? toNumberOrNull(rawValue) : String(rawValue || "").trim();

        if (parsed === null || parsed === "") {
          delete nextValidation[ruleKey];
        } else {
          nextValidation[ruleKey] = parsed;
        }

        return { ...field, validation: nextValidation };
      });

      return { ...prev, fields };
    });
  }

  function getValidationValue(field, ruleKey) {
    const value = field?.validation?.[ruleKey];
    return value === undefined || value === null ? "" : String(value);
  }

  function toggleFieldSettings(fieldKey) {
    setSettingsOpenByField((current) => ({
      ...current,
      [fieldKey]: !current[fieldKey],
    }));
  }

  function addSection() {
    let index = sectionNames.length + 1;
    let nextName = `Section ${index}`;
    const existing = new Set(sectionNames.map((name) => name.toLowerCase()));
    while (existing.has(nextName.toLowerCase())) {
      index += 1;
      nextName = `Section ${index}`;
    }
    patchSchema((prev) => ({ ...prev, sections: Array.from(new Set([...(prev.sections || []), nextName])) }));
  }

  function renameSection(oldName, nextName) {
    const trimmed = nextName.trim() || oldName;
    if (trimmed === oldName) {
      return;
    }
    const lower = trimmed.toLowerCase();
    if (sectionNames.some((section) => section !== oldName && section.toLowerCase() === lower)) {
      return;
    }
    patchSchema((prev) => ({
      ...prev,
      sections: (prev.sections || []).map((section) => (section === oldName ? trimmed : section)),
      fields: prev.fields.map((field) => (field.section === oldName ? { ...field, section: trimmed } : field)),
    }));
  }

  function deleteSection(sectionName) {
    if (!sectionName) return;
    if (sectionNames.length <= 1) {
      setError("At least one section must exist.");
      return;
    }
    const fallbackSection = sectionNames.find((name) => name !== sectionName) || "Main";
    patchSchema((prev) => ({
      ...prev,
      sections: (prev.sections || []).filter((section) => section !== sectionName),
      fields: prev.fields.map((field) => (field.section === sectionName ? { ...field, section: fallbackSection } : field)),
    }));
  }

  function startPaletteDrag(event, type) {
    paletteDragRef.current = type;
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData("text/plain", makeDragPayload("new-field", type));
  }

  function startTemplateDrag(event, templateId) {
    templateDragRef.current = templateId;
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData("text/plain", makeDragPayload("template", templateId));
  }

  function startFieldDrag(event, index) {
    dragSourceRef.current = index;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", makeDragPayload("field", String(index)));
  }

  function resetDragState() {
    dragSourceRef.current = null;
    paletteDragRef.current = null;
    templateDragRef.current = null;
    setActiveDropSection("");
  }

  function handleDropAtIndex(index, targetSection, event) {
    event.preventDefault();
    const payload = readDragPayload(event);
    const kind = payload.kind || (templateDragRef.current ? "template" : paletteDragRef.current ? "new-field" : "");
    const value = payload.value || (kind === "template" ? templateDragRef.current : kind === "new-field" ? paletteDragRef.current : "");
    if (kind === "template" || templates.some((item) => item.id === value)) {
      loadTemplate(value || templateDragRef.current);
      resetDragState();
      return;
    }
    if (kind === "new-field" && FIELD_TYPES.includes(value)) {
      addField(value, index, targetSection || sectionNames[0] || "Main");
      resetDragState();
      return;
    }
    const sourceIndex = dragSourceRef.current;
    if (sourceIndex === null || sourceIndex === undefined || sourceIndex === index) {
      resetDragState();
      return;
    }
    patchSchema((prev) => {
      const fields = [...prev.fields];
      const [moved] = fields.splice(sourceIndex, 1);
      const targetIndex = sourceIndex < index ? index - 1 : index;
      const movedField = targetSection ? { ...moved, section: targetSection } : moved;
      fields.splice(targetIndex, 0, movedField);
      return { ...prev, fields };
    });
    resetDragState();
  }

  function handleBuilderDrop(event) {
    event.preventDefault();
    const payload = readDragPayload(event);
    const kind = payload.kind || (templateDragRef.current ? "template" : paletteDragRef.current ? "new-field" : "");
    const value = payload.value || (kind === "template" ? templateDragRef.current : kind === "new-field" ? paletteDragRef.current : "");
    if (kind === "template" || templates.some((item) => item.id === value)) {
      loadTemplate(value || templateDragRef.current);
      resetDragState();
      return;
    }
    if (kind === "new-field" && FIELD_TYPES.includes(value)) {
      addField(value, schema.fields.length);
    }
    resetDragState();
  }

  function getSectionInsertIndex(sectionName) {
    let lastIndex = -1;
    schema.fields.forEach((field, index) => {
      if ((field.section || sectionNames[0] || "Main") === sectionName) {
        lastIndex = index;
      }
    });
    return lastIndex === -1 ? schema.fields.length : lastIndex + 1;
  }

  function handleSectionDrop(sectionName, event) {
    event.preventDefault();
    const payload = readDragPayload(event);
    const kind = payload.kind || (templateDragRef.current ? "template" : paletteDragRef.current ? "new-field" : "");
    const value = payload.value || (kind === "template" ? templateDragRef.current : kind === "new-field" ? paletteDragRef.current : "");

    if (kind === "template" || templates.some((item) => item.id === value)) {
      loadTemplate(value || templateDragRef.current);
      resetDragState();
      return;
    }

    if (kind === "new-field" && FIELD_TYPES.includes(value)) {
      addField(value, getSectionInsertIndex(sectionName), sectionName);
      resetDragState();
      return;
    }

    const sourceIndex = dragSourceRef.current;
    if (sourceIndex === null || sourceIndex === undefined) {
      resetDragState();
      return;
    }

    updateField(sourceIndex, { section: sectionName });
    resetDragState();
  }

  function handleSectionDragLeave(sectionName, event) {
    const next = event.relatedTarget;
    if (next && event.currentTarget.contains(next)) {
      return;
    }
    if (activeDropSection === sectionName) {
      setActiveDropSection("");
    }
  }

  async function saveForm({ asDraft = false, goFill = false } = {}) {
    if (!schema.form_name.trim()) {
      setError("Form name is required");
      return;
    }
    if (!schema.fields.length) {
      setError("Add at least one field");
      return;
    }
    setSaving(true);
    setError("");
    setMessage("");
    const payload = {
      ...schema,
      form_name: schema.form_name.trim(),
      is_draft: asDraft,
      created_by: user?.email || user?.name || "react",
      created_by_email: user?.email || "",
      fields: schema.fields.map((field) => ({
        ...field,
        label: field.label.trim(),
        id: toId(field.id || field.label),
        options: ["select", "radio", "checkbox"].includes(field.type) ? (Array.isArray(field.options) ? field.options : []).filter(Boolean) : null,
      })),
    };
    try {
      const result = await apiRequest("/api/save-form", { method: "POST", body: payload, token });
      const dbId = result.db_id || result.saved?.db_id || schema.db_id;
      setSchema({ ...payload, db_id: dbId || null, form_id: dbId ? String(dbId) : payload.form_id });
      if (dbId) localStorage.setItem("selected_form_id", String(dbId));
      setMessage(asDraft ? "Draft saved successfully." : "Form saved successfully.");
      if (goFill && dbId) navigate(`/fill?form_id=${dbId}`);
    } catch (err) {
      setError(err.message || "Save failed");
    } finally {
      setSaving(false);
    }
  }

  function clearForm() {
    setSchema({ form_name: "My Form", fields: [], webhook_url: "", allow_form_delete: false, is_draft: false, sections: ["Main"] });
    setSettingsOpenByField({});
    setSelectedTemplate("");
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("template_id");
    nextParams.delete("template");
    navigate(`/create${nextParams.toString() ? `?${nextParams.toString()}` : ""}`, { replace: true });
    setMessage("");
    setError("");
  }

  const FIELD_TYPE_ICONS = { text: "Aa", email: "✉", tel: "📞", number: "#", date: "📅", textarea: "¶", select: "▾", radio: "◉", checkbox: "☑" };

  return (
    <div className="cp-root">
      {/* ── Page header ── */}
      <div className="cp-header">
        <div>
          <h1 className="cp-header-title">Create Form</h1>
          <p className="cp-header-sub">Build a form from scratch or start from a selected template.</p>
        </div>
        <div className="cp-header-actions">
          <button className="cp-btn-ghost" type="button" onClick={clearForm}>Clear</button>
          <button className="cp-btn-ghost" type="button" disabled={saving} onClick={() => saveForm({ asDraft: true })}>{saving ? "Saving…" : "Save Draft"}</button>
          <button className="cp-btn-primary" type="button" disabled={saving} onClick={() => saveForm({ asDraft: false, goFill: true })}>{saving ? "Saving…" : "Save & Fill →"}</button>
        </div>
      </div>

      {error ? <div className="cp-alert cp-alert--error">{error}</div> : null}
      {message ? <div className="cp-alert cp-alert--success">{message}</div> : null}

      <div className="cp-layout">
        {/* ── LEFT: Field tools ── */}
        <aside className="cp-left-rail">
          <div className="cp-left-card">
            <div className="cp-palette-header">
              <span className="cp-palette-label">Field Types</span>
            </div>
            <p className="cp-panel-sub">Drag a field into the canvas on the right.</p>
            <div className="cp-palette">
              {FIELD_TYPES.map((type) => (
                <button
                  key={type}
                  type="button"
                  className="cp-palette-btn"
                  draggable
                  onDragStart={(e) => startPaletteDrag(e, type)}
                  onDragEnd={resetDragState}
                  onClick={() => addField(type)}
                  title={`Add ${type} field`}
                >
                  <span className="cp-palette-icon">{FIELD_TYPE_ICONS[type] || "+"}</span>
                  <span className="cp-palette-type">{type}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="cp-left-card">
            <div className="cp-section-manager-header">
              <span className="cp-palette-label">Sections</span>
              <button type="button" className="cp-btn-ghost cp-btn-sm" onClick={addSection}>+ Add Section</button>
            </div>
            <div className="cp-section-manager-list">
              {sectionNames.map((section, idx) => (
                <div key={`sr-${idx}`} className="cp-section-row">
                  <input
                    className="cp-section-name-input"
                    value={section}
                    onChange={(e) => renameSection(section, e.target.value)}
                  />
                  <span className="cp-section-count">{schema.fields.filter((f) => (f.section || sectionNames[0] || "Main") === section).length} fields</span>
                  <button type="button" className="cp-btn-danger-sm" onClick={() => deleteSection(section)}>✕</button>
                </div>
              ))}
            </div>
          </div>
        </aside>

        {/* ── RIGHT: Builder workspace ── */}
        <main className="cp-workspace">
          {selectedTemplate ? (
            <div className="cp-workspace-card cp-template-banner">
              <div>
                <p className="cp-panel-sub">Template loaded</p>
                <h2 className="cp-panel-title">{templates.find((item) => item.id === selectedTemplate)?.name || selectedTemplate}</h2>
                <p className="cp-panel-sub">You can edit the fields, add new ones, or clear this template and start fresh.</p>
              </div>
              <div className="cta-row">
                <button className="cp-btn-ghost" type="button" onClick={() => navigate("/templates")}>Pick another template</button>
                <button className="cp-btn-primary" type="button" onClick={clearForm}>Start new form</button>
              </div>
            </div>
          ) : null}

          {/* Form title */}
          <div className="cp-workspace-card">
            <input
              className="cp-form-title-input"
              value={schema.form_name}
              onChange={(e) => patchSchema({ form_name: e.target.value })}
              placeholder="Untitled Form"
            />
            <div className="cp-form-meta-row">
              <label className="cp-toggle-label">
                <input type="checkbox" checked={schema.is_draft} onChange={(e) => patchSchema({ is_draft: e.target.checked })} />
                <span>Draft</span>
              </label>
              <label className="cp-toggle-label">
                <input type="checkbox" checked={schema.allow_form_delete} onChange={(e) => patchSchema({ allow_form_delete: e.target.checked })} />
                <span>Allow delete</span>
              </label>
              <input
                className="cp-webhook-input"
                placeholder="Webhook URL (optional)"
                value={schema.webhook_url || ""}
                onChange={(e) => patchSchema({ webhook_url: e.target.value })}
              />
            </div>
          </div>

          {/* Drop zone hint */}
          <div
            className="cp-dropzone"
            onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }}
            onDrop={handleBuilderDrop}
          >
            <span className="cp-dropzone-icon">⊕</span>
            <span>Drop a template or field type here</span>
          </div>

          {/* Fields canvas */}
          {schema.fields.length === 0 ? (
            <div
              className="cp-canvas-empty"
              onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }}
              onDrop={handleBuilderDrop}
            >
              <span style={{ fontSize: "2rem" }}>📋</span>
              <p>Start by loading a template or adding fields above.</p>
            </div>
          ) : (
            <div className="cp-builder-sections">
              {groupedSections.map(({ sectionName, items }) => (
                <div key={sectionName} className="cp-builder-section">
                  <div className="cp-builder-section-header">
                    <span className="cp-builder-section-title">{sectionName}</span>
                    <span className="cp-builder-section-count">{items.length} field{items.length !== 1 ? "s" : ""}</span>
                  </div>
                  <div
                    className={`cp-fields-grid${activeDropSection === sectionName ? " cp-fields-grid--drop" : ""}`}
                    onDragEnter={() => setActiveDropSection(sectionName)}
                    onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; if (activeDropSection !== sectionName) setActiveDropSection(sectionName); }}
                    onDragLeave={(e) => handleSectionDragLeave(sectionName, e)}
                    onDrop={(e) => handleSectionDrop(sectionName, e)}
                  >
                    {items.length === 0 ? (
                      <div className="cp-fields-empty">Drop fields here</div>
                    ) : null}
                    {items.map(({ field, index }) => {
                      const fieldKey = `${field.id}-${index}`;
                      const settingsOpen = Boolean(settingsOpenByField[fieldKey]);
                      const showTextRules = ["text", "textarea", "email", "tel"].includes(field.type);
                      const showNumberRules = field.type === "number";
                      const showDateRules = field.type === "date";
                      const guideText = getValidationGuide(field.type, field.label);
                      return (
                      <article
                        key={`${field.id}-${index}`}
                        className={`cp-field-card${field.grid_span === 2 ? " cp-field-card--full" : ""}`}
                        draggable
                        onDragStart={(e) => startFieldDrag(e, index)}
                        onDragEnd={resetDragState}
                        onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }}
                        onDrop={(e) => handleDropAtIndex(index, sectionName, e)}
                      >
                        <div className="cp-field-drag-handle" title="Drag to reorder">⠿</div>
                        <div className="cp-field-body">
                          <div className="cp-field-row">
                            <input
                              className="cp-field-label-input"
                              value={field.label}
                              onChange={(e) => updateField(index, { label: e.target.value })}
                              placeholder="Field label"
                            />

                            <div className="cp-field-header-actions">
                              <button
                                type="button"
                                className={`cp-icon-btn${settingsOpen ? " cp-icon-btn--active" : ""}`}
                                onClick={() => toggleFieldSettings(fieldKey)}
                                title="Field settings"
                                aria-label={`Toggle settings for ${field.label || "field"}`}
                              >
                                ⚙
                              </button>
                              <button type="button" className="cp-icon-btn" onClick={() => moveField(index, -1)} title="Move up">↑</button>
                              <button type="button" className="cp-icon-btn" onClick={() => moveField(index, 1)} title="Move down">↓</button>
                              <button type="button" className="cp-icon-btn cp-icon-btn--danger" onClick={() => removeField(index)} title="Remove">✕</button>
                            </div>
                          </div>

                          <div className="cp-field-subline">{FIELD_TYPE_LABELS[field.type] || "Field"}</div>

                          {settingsOpen ? (
                            <div className="cp-field-settings-panel">
                              <div className="cp-settings-row">
                                <label className="cp-settings-label" htmlFor={`field-type-${fieldKey}`}>Field Type</label>
                                <select
                                  id={`field-type-${fieldKey}`}
                                  className="cp-field-type-select"
                                  value={field.type}
                                  onChange={(e) => updateFieldType(index, e.target.value)}
                                >
                                  {FIELD_TYPES.map((t) => <option key={t} value={t}>{FIELD_TYPE_LABELS[t] || t}</option>)}
                                </select>
                              </div>

                              <input
                                className="cp-field-prompt-input"
                                value={field.prompt || ""}
                                onChange={(e) => updateFieldPrompt(index, e.target.value)}
                                placeholder="Voice prompt (optional)"
                              />

                              {["select", "radio", "checkbox"].includes(field.type) ? (
                                <input
                                  className="cp-field-options-input"
                                  value={Array.isArray(field.options) ? field.options.join(", ") : ""}
                                  onChange={(e) => updateFieldOptions(index, e.target.value)}
                                  placeholder="Options: comma separated"
                                />
                              ) : null}

                              <div className="cp-field-footer">
                                <div className="cp-field-footer-left">
                                  <label className="cp-toggle-label cp-toggle-label--sm">
                                    <input type="checkbox" checked={field.required} onChange={(e) => updateFieldRequired(index, e.target.checked)} />
                                    <span>Required</span>
                                  </label>
                                  <select
                                    className="cp-field-section-select"
                                    value={field.section || sectionNames[0] || "Main"}
                                    onChange={(e) => updateFieldSection(index, e.target.value)}
                                  >
                                    {sectionNames.map((s) => <option key={s} value={s}>{s}</option>)}
                                  </select>
                                  <button type="button" className="cp-btn-ghost cp-btn-sm" onClick={() => toggleFieldSpan(index)}>
                                    {field.grid_span === 2 ? "↔ Full" : "↕ Half"}
                                  </button>
                                </div>
                              </div>

                              <div className="cp-validation-box">
                                <div className="cp-validation-title">Validation Rules</div>
                                <p className="cp-validation-help">{guideText}</p>

                                {showNumberRules ? (
                                  <div className="cp-validation-grid">
                                    <label className="cp-validation-field">
                                      <span>Minimum Value</span>
                                      <input
                                        className="cp-field-options-input"
                                        type="number"
                                        value={getValidationValue(field, "min")}
                                        onChange={(e) => updateFieldValidationRule(index, "min", e.target.value, { numeric: true })}
                                        placeholder="e.g. 0"
                                      />
                                    </label>
                                    <label className="cp-validation-field">
                                      <span>Maximum Value</span>
                                      <input
                                        className="cp-field-options-input"
                                        type="number"
                                        value={getValidationValue(field, "max")}
                                        onChange={(e) => updateFieldValidationRule(index, "max", e.target.value, { numeric: true })}
                                        placeholder="e.g. 100"
                                      />
                                    </label>
                                  </div>
                                ) : null}

                                {showDateRules ? (
                                  <div className="cp-validation-grid">
                                    <label className="cp-validation-field">
                                      <span>Earliest Date</span>
                                      <input
                                        className="cp-field-options-input"
                                        type="date"
                                        value={getValidationValue(field, "min")}
                                        onChange={(e) => updateFieldValidationRule(index, "min", e.target.value)}
                                      />
                                    </label>
                                    <label className="cp-validation-field">
                                      <span>Latest Date</span>
                                      <input
                                        className="cp-field-options-input"
                                        type="date"
                                        value={getValidationValue(field, "max")}
                                        onChange={(e) => updateFieldValidationRule(index, "max", e.target.value)}
                                      />
                                    </label>
                                    {DOB_LABEL_PATTERN.test(field.label || "") ? (
                                      <>
                                        <label className="cp-validation-field">
                                          <span>Minimum Age</span>
                                          <input
                                            className="cp-field-options-input"
                                            type="number"
                                            min="0"
                                            value={getValidationValue(field, "min_age")}
                                            onChange={(e) => updateFieldValidationRule(index, "min_age", e.target.value, { numeric: true })}
                                            placeholder="e.g. 18"
                                          />
                                        </label>
                                        <label className="cp-validation-field">
                                          <span>Maximum Age</span>
                                          <input
                                            className="cp-field-options-input"
                                            type="number"
                                            min="0"
                                            value={getValidationValue(field, "max_age")}
                                            onChange={(e) => updateFieldValidationRule(index, "max_age", e.target.value, { numeric: true })}
                                            placeholder="e.g. 65"
                                          />
                                        </label>
                                      </>
                                    ) : null}
                                  </div>
                                ) : null}

                                {showTextRules ? (
                                  <div className="cp-validation-grid">
                                    <label className="cp-validation-field">
                                      <span>Minimum Length</span>
                                      <input
                                        className="cp-field-options-input"
                                        type="number"
                                        min="0"
                                        value={getValidationValue(field, "min_length")}
                                        onChange={(e) => updateFieldValidationRule(index, "min_length", e.target.value, { numeric: true })}
                                        placeholder="e.g. 2"
                                      />
                                    </label>
                                    <label className="cp-validation-field">
                                      <span>Maximum Length</span>
                                      <input
                                        className="cp-field-options-input"
                                        type="number"
                                        min="0"
                                        value={getValidationValue(field, "max_length")}
                                        onChange={(e) => updateFieldValidationRule(index, "max_length", e.target.value, { numeric: true })}
                                        placeholder="e.g. 120"
                                      />
                                    </label>
                                    <label className="cp-validation-field cp-validation-pattern">
                                      <span>Pattern</span>
                                      <input
                                        className="cp-field-options-input"
                                        value={getValidationValue(field, "pattern")}
                                        onChange={(e) => updateFieldValidationRule(index, "pattern", e.target.value)}
                                        placeholder="regex or keywords: email, phone"
                                      />
                                    </label>
                                  </div>
                                ) : null}
                              </div>
                            </div>
                          ) : (
                            <div className="cp-field-settings-hint">Use ⚙ to edit prompt, options, section, width, and validation rules.</div>
                          )}
                        </div>
                      </article>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Bottom action bar */}
          <div className="cp-action-bar">
            <button className="cp-btn-ghost" type="button" onClick={clearForm}>Clear All</button>
            <div style={{ display: "flex", gap: "0.5rem" }}>
              <button className="cp-btn-ghost" type="button" disabled={saving} onClick={() => saveForm({ asDraft: true })}>{saving ? "Saving…" : "Save as Draft"}</button>
              <button className="cp-btn-secondary" type="button" disabled={saving} onClick={() => saveForm({ asDraft: false })}>{saving ? "Saving…" : "Save Form"}</button>
              <button className="cp-btn-primary" type="button" disabled={saving} onClick={() => saveForm({ asDraft: false, goFill: true })}>{saving ? "Saving…" : "Save & Fill →"}</button>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
