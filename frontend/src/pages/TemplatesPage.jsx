import { motion } from "framer-motion";
import { Link, useNavigate } from "react-router-dom";
import { useEffect, useMemo, useState } from "react";
import { apiRequest } from "../services/api";
import { useAuth } from "../AuthContext";

function templateIcon(name) {
  const map = {
    leave: "🏖️",
    appointment: "📅",
    meeting: "🤝",
    invoice: "🧾",
    grocery: "🛒",
    rsvp: "🎉",
    feedback: "💬",
    student: "🎓",
    complaint: "⚠️",
    bug: "🐛",
    support: "🎧",
    hiring: "🧑‍💼",
    onboarding: "🚀",
    registration: "🪪",
  };
  const lower = String(name || "").toLowerCase();
  const key = Object.keys(map).find((item) => lower.includes(item));
  return key ? map[key] : "📋";
}

function normalizeTemplate(template) {
  if (!template) return null;
  const fields = Array.isArray(template.fields) ? template.fields : [];
  const sections = Array.isArray(template.sections)
    ? Array.from(new Set(template.sections.map((section) => String(section || "").trim()).filter(Boolean)))
    : [];
  return {
    id: template.id,
    name: template.name || template.form_name || template.id,
    description: template.description || "",
    category: template.category || "forms",
    fields,
    field_count: Number(template.field_count || fields.length || 0),
    sections,
  };
}

const floatingOffsets = [
  { y: [0, -10, 0], x: [0, 4, 0] },
  { y: [0, 8, 0], x: [0, -3, 0] },
  { y: [0, -6, 0], x: [0, 2, 0] },
];

export default function TemplatesPage() {
  const { token } = useAuth();
  const navigate = useNavigate();
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    async function load() {
      setLoading(true);
      setError("");
      try {
        const list = await apiRequest("/api/templates", { token });
        if (active) setTemplates((list.templates || []).map(normalizeTemplate).filter(Boolean));
      } catch (err) {
        if (active) setError(err.message || "Failed to load templates");
      } finally {
        if (active) setLoading(false);
      }
    }

    load();
    return () => {
      active = false;
    };
  }, [token]);

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((template) => {
      const name = String(template.name || "").toLowerCase();
      const desc = String(template.description || "").toLowerCase();
      const cat = String(template.category || "forms").toLowerCase();
      return (category === "all" || category === cat) && (!q || name.includes(q) || desc.includes(q));
    });
  }, [category, search, templates]);

  const stats = useMemo(() => ({
    templates: templates.length,
    categories: new Set(templates.map((template) => template.category || "forms")).size,
    fields: templates.reduce((sum, template) => sum + Number(template.field_count || template.fields?.length || 0), 0),
  }), [templates]);

  return (
    <section className="stack template-page">
      <div className="template-hero panel">
        <div className="template-hero-copy">
          <p className="kicker">TEMPLATE GALLERY</p>
          <h1>Choose a starting point, then move into the builder.</h1>
          <p>
            Browse ready-made cards with a cleaner visual style. Pick one to open the builder, or start from scratch.
          </p>
          <div className="cta-row">
            <button className="solid-btn" type="button" onClick={() => navigate("/create")}>Create New</button>
            <Link className="ghost-btn" to="/forms">Saved Forms</Link>
          </div>
        </div>

        <div className="template-hero-metrics">
          <article className="metric-card"><h2>{stats.templates}</h2><p>Templates</p></article>
          <article className="metric-card"><h2>{stats.categories}</h2><p>Categories</p></article>
          <article className="metric-card"><h2>{stats.fields}</h2><p>Total fields</p></article>
        </div>
      </div>

      <div className="template-toolbar panel">
        <label className="template-search">
          <span>Search</span>
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search templates…" />
        </label>
        <div className="template-filters">
          {[
            ["all", "All"],
            ["business", "Business"],
            ["personal", "Personal"],
            ["survey", "Survey"],
            ["forms", "Forms"],
          ].map(([value, label]) => (
            <button key={value} type="button" className={`cp-chip${category === value ? " cp-chip--active" : ""}`} onClick={() => setCategory(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {error ? <p className="error-text panel">{error}</p> : null}

      {loading ? (
        <div className="panel">Loading templates...</div>
      ) : filteredTemplates.length === 0 ? (
        <div className="panel">No templates match your search.</div>
      ) : (
        <div className="template-grid">
          {filteredTemplates.map((template, index) => (
            <motion.article
              key={template.id}
              className="template-card panel"
              initial={{ opacity: 0, y: 18, rotate: -1 }}
              animate={{ opacity: 1, y: 0, rotate: 0 }}
              transition={{ duration: 0.32, delay: index * 0.03, ease: [0.4, 0, 0.2, 1] }}
              whileHover={{ y: -8, rotate: 0.4, boxShadow: "0 22px 60px rgba(15,23,42,0.12)" }}
            >
              <motion.div
                className="template-card-float template-card-float--1"
                animate={floatingOffsets[0]}
                transition={{ duration: 5.5, repeat: Infinity, ease: "easeInOut" }}
                aria-hidden="true"
              />
              <motion.div
                className="template-card-float template-card-float--2"
                animate={floatingOffsets[1]}
                transition={{ duration: 6.5, repeat: Infinity, ease: "easeInOut", delay: 0.7 }}
                aria-hidden="true"
              />

              <div className="template-card-top">
                <span className="template-card-icon">{templateIcon(template.name)}</span>
                <span className="cp-tmpl-badge">{template.category || "forms"}</span>
              </div>

              <h2>{template.name}</h2>
              <p>{template.description || "A ready-made layout you can open in the builder and customize."}</p>

              <div className="template-card-stats">
                <span>{Number(template.field_count || template.fields?.length || 0)} fields</span>
                <span>{Array.isArray(template.sections) && template.sections.length ? `${template.sections.length} sections` : "Single section"}</span>
              </div>

              <div className="cta-row template-card-actions">
                <button className="solid-btn" type="button" onClick={() => navigate(`/create?template_id=${encodeURIComponent(template.id)}`)}>
                  Choose
                </button>
                <button className="ghost-btn" type="button" onClick={() => navigate("/create")}>Create New</button>
              </div>
            </motion.article>
          ))}
        </div>
      )}
    </section>
  );
}
