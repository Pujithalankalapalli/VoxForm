import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import { Link } from "react-router-dom";
import { apiRequest } from "../services/api";
import { useAuth } from "../AuthContext";

function dateFmt(value) {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString();
}

export default function FormsPage() {
  const { token } = useAuth();
  const [forms, setForms] = useState([]);
  const [drafts, setDrafts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState("");
  const [embedForm, setEmbedForm] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    async function load() {
      setLoading(true);
      setError("");
      try {
        const [savedForms, userDrafts] = await Promise.all([
          apiRequest("/api/saved-forms", { token }),
          apiRequest("/user-forms/drafts", { token }),
        ]);
        if (!active) return;
        setForms(savedForms.forms || []);
        setDrafts(userDrafts || []);
      } catch (err) {
        if (!active) return;
        setError(err.message || "Failed to load forms");
      } finally {
        if (active) setLoading(false);
      }
    }

    load();
    return () => {
      active = false;
    };
  }, [token]);

  const stats = useMemo(
    () => ({
      forms: forms.length,
      drafts: drafts.length,
      responses: forms.reduce((sum, form) => sum + Number(form.response_count || 0), 0),
    }),
    [forms, drafts],
  );

  async function deleteForm(formId) {
    if (!formId) return;
    setDeletingId(String(formId));
    setError("");
    try {
      await apiRequest(`/api/forms/${formId}`, {
        method: "DELETE",
        token,
      });
      setForms((prev) => prev.filter((f) => String(f.db_id || f.form_id) !== String(formId)));
    } catch (err) {
      setError(err.message || "Failed to delete form");
    } finally {
      setDeletingId("");
    }
  }

  function openEmbed(form) {
    setEmbedForm(form);
  }

  async function copyEmbedText(text) {
    await navigator.clipboard.writeText(text);
  }

  function embedSnippet(form) {
    const formId = form.db_id || form.form_id || "";
    const formName = String(form.form_name || "Untitled Form").replaceAll('"', "&quot;");
    // Always use the FastAPI backend origin, not the Vite dev server.
    // In dev: VITE_API_BASE = "http://localhost:8000", in prod: same origin.
    const apiBase = import.meta.env.VITE_API_BASE || "http://localhost:8000";
    return {
      script: `<script src="${apiBase}/static/voxform.js" data-form-id="${encodeURIComponent(formId)}"><\/script>`,
      iframe: `<iframe src="${apiBase}/embed-form?form_id=${encodeURIComponent(formId)}" style="width:100%;height:650px;border:none;border-radius:12px;" title="${formName}" allow="microphone"></iframe>`,
    };
  }

  return (
    <motion.section
      className="stack ui-animated-page"
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.32, ease: [0.4, 0, 0.2, 1] }}
    >
      <motion.div className="split-head panel glass-panel" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05, duration: 0.28 }}>
        <div>
          <h1>Form Library</h1>
          <p>Manage all saved forms and continue your in-progress draft responses.</p>
        </div>
        <Link to="/create" className="solid-btn">
          New Form
        </Link>
      </motion.div>

      <div className="stats-row">
        {[
          [stats.forms, "Saved forms"],
          [stats.drafts, "Draft responses"],
          [stats.responses, "Total collected"],
        ].map(([value, label], index) => (
          <motion.article
            key={label}
            className="metric-card metric-card--float"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.08 + index * 0.05, duration: 0.28 }}
            whileHover={{ y: -4, boxShadow: "0 16px 34px rgba(15,23,42,0.12)" }}
          >
            <h2>{value}</h2>
            <p>{label}</p>
          </motion.article>
        ))}
      </div>

      {error ? <p className="error-text panel">{error}</p> : null}

      <section className="panel panel--animated">
        <h2>Saved forms</h2>
        {loading ? (
          <p>Loading forms...</p>
        ) : forms.length === 0 ? (
          <p>No forms saved yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Fields</th>
                  <th>Responses</th>
                  <th>Updated</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {forms.map((form) => (
                  <tr key={form.db_id || form.form_id || form.form_name}>
                    <td>{form.form_name || "Untitled"}</td>
                    <td>{Array.isArray(form.fields) ? form.fields.length : 0}</td>
                    <td>{form.response_count || 0}</td>
                    <td>{dateFmt(form.saved_at)}</td>
                    <td>
                      {Number.isFinite(Number(form.db_id)) ? (
                      <div className="cta-row">
                        <Link className="inline-link" to={`/create?form_id=${form.db_id || form.form_id}`}>
                          Edit
                        </Link>
                        <Link className="inline-link" to={`/fill?form_id=${form.db_id || form.form_id}`}>
                          Fill
                        </Link>
                        <button className="ghost-btn" type="button" onClick={() => openEmbed(form)}>
                          Embed
                        </button>
                        <button
                          className="ghost-btn"
                          type="button"
                          disabled={deletingId === String(form.db_id || form.form_id)}
                          onClick={() => deleteForm(form.db_id || form.form_id)}
                        >
                          {deletingId === String(form.db_id || form.form_id) ? "Deleting..." : "Delete"}
                        </button>
                      </div>
                      ) : (
                        <div className="cta-row">
                          <Link className="inline-link" to={`/create?form_id=${form.form_id || ""}`}>
                            Edit
                          </Link>
                          <Link className="inline-link" to={`/fill?form_id=${form.form_id || ""}`}>
                            Fill
                          </Link>
                          <button className="ghost-btn" type="button" onClick={() => openEmbed(form)}>
                            Embed
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel panel--animated">
        <h2>Draft responses</h2>
        {loading ? (
          <p>Loading drafts...</p>
        ) : drafts.length === 0 ? (
          <p>No drafts found.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Form</th>
                  <th>Saved At</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {drafts.map((draft) => (
                  <tr key={draft.response_id}>
                    <td>{draft.form_name || "Untitled"}</td>
                    <td>{dateFmt(draft.saved_at)}</td>
                    <td>
                      <Link
                        className="inline-link"
                        to={`/fill?form_id=${draft.form_id || ""}&draft=${draft.response_id}`}
                      >
                        Continue Draft
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {embedForm ? createPortal(
        <div className="modal-backdrop" onClick={() => setEmbedForm(null)} role="presentation">
          <div className="modal-card" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="embed-modal-title">
            <div className="split-head" style={{ marginBottom: "1.25rem" }}>
              <div>
                <h2 id="embed-modal-title" style={{ marginBottom: "0.2rem" }}>Embed Form</h2>
                <p style={{ fontSize: "0.85rem" }}>{embedForm.form_name || "Untitled"}</p>
              </div>
              <button className="ghost-btn" type="button" onClick={() => setEmbedForm(null)}>
                ✕ Close
              </button>
            </div>
            <div className="stack">
              {(() => {
                const snippets = embedSnippet(embedForm);
                return (
                  <>
                    <div className="embed-snippet-block">
                      <div className="embed-snippet-label">
                        <span>Script tag</span>
                        <button className="ghost-btn" style={{ padding: "0.3rem 0.7rem", fontSize: "0.78rem" }} type="button" onClick={() => copyEmbedText(snippets.script)}>
                          Copy
                        </button>
                      </div>
                      <textarea readOnly rows={3} value={snippets.script} style={{ fontFamily: "monospace", fontSize: "0.8rem" }} />
                    </div>
                    <div className="embed-snippet-block">
                      <div className="embed-snippet-label">
                        <span>Iframe embed</span>
                        <button className="solid-btn" style={{ padding: "0.3rem 0.7rem", fontSize: "0.78rem" }} type="button" onClick={() => copyEmbedText(snippets.iframe)}>
                          Copy
                        </button>
                      </div>
                      <textarea readOnly rows={4} value={snippets.iframe} style={{ fontFamily: "monospace", fontSize: "0.8rem" }} />
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        </div>,
        document.body
      ) : null}
    </motion.section>
  );
}
