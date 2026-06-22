import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import { apiUrl } from "../services/api";
import { useAuth } from "../AuthContext";

function dateFmt(value) {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString();
}

export default function SubmissionsPage() {
  const { token } = useAuth();
  const [submissions, setSubmissions] = useState([]);
  const [viewing, setViewing] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    async function load() {
      setLoading(true);
      setError("");
      try {
        const response = await fetch(apiUrl("/user-forms/my"), {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const payload = await response.json();
        if (!active) return;
        setSubmissions(Array.isArray(payload) ? payload : payload.submissions || []);
      } catch (err) {
        if (!active) return;
        setError(err.message || "Could not load submissions");
      } finally {
        if (active) setLoading(false);
      }
    }

    load();
    return () => {
      active = false;
    };
  }, [token]);

  const rows = useMemo(
    () => submissions.map((row, idx) => ({
      key: row.response_id || idx,
      form_name: row.form_name || "Untitled Form",
      submitted_at: row.submitted_at,
      submitted_data:
        (row.submitted_data && typeof row.submitted_data === "object")
          ? row.submitted_data
          : Object.fromEntries(
              (Array.isArray(row.fields) ? row.fields : [])
                .filter((item) => item?.field_id)
                .map((item) => [item.field_id, item.value ?? ""]),
            ),
    })),
    [submissions],
  );

  async function downloadExport(format) {
    setExporting(format);
    try {
      const endpoint = format === "csv" ? "/user-forms/export/csv" : "/user-forms/export/json";
      const response = await fetch(apiUrl(endpoint), {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!response.ok) {
        throw new Error(`Export failed (HTTP ${response.status})`);
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = format === "csv" ? "my_submitted_data.csv" : "my_submitted_data.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message || "Export failed");
    } finally {
      setExporting("");
    }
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
          <h1>Submissions</h1>
          <p>Review captured responses and export for analytics or downstream workflows.</p>
        </div>
        <div className="cta-row">
          <button
            type="button"
            className="ghost-btn"
            onClick={() => void downloadExport("json")}
            disabled={exporting === "json"}
          >
            {exporting === "json" ? "Exporting JSON..." : "Export JSON"}
          </button>
          <button
            type="button"
            className="solid-btn"
            onClick={() => void downloadExport("csv")}
            disabled={exporting === "csv"}
          >
            {exporting === "csv" ? "Exporting CSV..." : "Export CSV"}
          </button>
        </div>
      </motion.div>

      {error ? <p className="error-text panel">{error}</p> : null}

      <section className="panel panel--animated">
        {loading ? (
          <p>Loading submissions...</p>
        ) : submissions.length === 0 ? (
          <p>No submissions yet. Fill a form first to see responses here.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Form</th>
                  <th>Submitted</th>
                  <th>View</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key}>
                    <td>{row.form_name}</td>
                    <td>{dateFmt(row.submitted_at)}</td>
                    <td>
                      <button type="button" className="ghost-btn" onClick={() => setViewing(row)}>
                        View
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {viewing ? createPortal(
        <div className="modal-backdrop" onClick={() => setViewing(null)} role="presentation">
          <div className="modal-card" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="modal-title">
            <div className="split-head" style={{ marginBottom: "1.25rem" }}>
              <div>
                <h2 id="modal-title" style={{ marginBottom: "0.2rem" }}>Submitted Data</h2>
                <p style={{ fontSize: "0.85rem" }}>{viewing.form_name} · {dateFmt(viewing.submitted_at)}</p>
              </div>
              <button className="ghost-btn" type="button" onClick={() => setViewing(null)}>
                ✕ Close
              </button>
            </div>

            {/* Field-by-field table view */}
            <div className="modal-field-list">
              {Object.entries(viewing.submitted_data || {}).length === 0 ? (
                <p style={{ color: "var(--text-2)", fontSize: "0.88rem" }}>No data recorded.</p>
              ) : (
                Object.entries(viewing.submitted_data || {}).map(([key, val]) => (
                  <div key={key} className="modal-field-row">
                    <span className="modal-field-key">{key.replace(/_/g, " ")}</span>
                    <span className="modal-field-val">{String(val ?? "—")}</span>
                  </div>
                ))
              )}
            </div>

            {/* Raw JSON toggle */}
            <details style={{ marginTop: "1rem" }}>
              <summary style={{ fontSize: "0.8rem", color: "var(--text-3)", cursor: "pointer", userSelect: "none" }}>
                View raw JSON
              </summary>
              <textarea
                readOnly
                rows={10}
                style={{ marginTop: "0.6rem", width: "100%", fontSize: "0.8rem", fontFamily: "monospace", resize: "vertical" }}
                value={JSON.stringify(viewing.submitted_data || {}, null, 2)}
              />
            </details>
          </div>
        </div>,
        document.body
      ) : null}
    </motion.section>
  );
}
