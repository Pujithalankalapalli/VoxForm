import { useEffect, useState } from "react";
import { apiRequest } from "../services/api";
import { useAuth } from "../AuthContext";

function formatPercent(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  return `${Number(value).toFixed(2)}%`;
}

function formatMinutes(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  return `${Number(value).toFixed(2)} min`;
}

function formatCount(value) {
  return Number(value ?? 0).toLocaleString();
}

export default function AdminPage() {
  const { token } = useAuth();
  const [stats, setStats] = useState(null);
  const [users, setUsers] = useState([]);
  const [submissions, setSubmissions] = useState([]);
  const [viewing, setViewing] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;

    async function load() {
      setLoading(true);
      setError("");
      try {
        const [dashboard, allSubmissions] = await Promise.all([
          apiRequest("/admin/dashboard", { token }),
          apiRequest("/admin/forms", { token }),
        ]);
        if (!active) return;
        setStats(dashboard.stats || null);
        setUsers(dashboard.users || []);
        setSubmissions(Array.isArray(allSubmissions) ? allSubmissions : []);
      } catch (err) {
        if (!active) return;
        setError(err.message || "Failed to load admin dashboard");
      } finally {
        if (active) setLoading(false);
      }
    }

    load();
    return () => {
      active = false;
    };
  }, [token]);

  return (
    <section className="stack admin-dashboard">
      <div className="panel admin-hero">
        <div>
          <p className="admin-kicker">Admin Console</p>
          <h1>Dashboard</h1>
          <p>Monitor platform usage, voice performance, integration speed, and user activity from one command center.</p>
        </div>
        <div className="admin-hero-meta">
          <div className="admin-hero-chip">
            <span>Live KPIs</span>
            <strong>{formatCount(stats?.submissions)}</strong>
          </div>
          <div className="admin-hero-chip admin-hero-chip--soft">
            <span>Voice mode share</span>
            <strong>{formatPercent(stats?.mode_share_voice_pct ?? stats?.completion_rate_voice_pct)}</strong>
          </div>
        </div>
      </div>

      {error ? <p className="error-text panel">{error}</p> : null}

      {loading ? (
        <section className="panel"><p>Loading dashboard...</p></section>
      ) : (
        <>
          <div className="admin-metrics-grid">
            <article className="metric-card admin-metric-card">
              <p className="metric-label">Users</p>
              <h2>{formatCount(stats?.users)}</h2>
              <p className="metric-helper">Registered non-admin accounts</p>
            </article>
            <article className="metric-card admin-metric-card">
              <p className="metric-label">Final submissions</p>
              <h2>{formatCount(stats?.submissions)}</h2>
              <p className="metric-helper">Published responses stored</p>
            </article>
            <article className="metric-card admin-metric-card">
              <p className="metric-label">Draft saves</p>
              <h2>{formatCount(stats?.drafts)}</h2>
              <p className="metric-helper">Autosaved in-progress entries</p>
            </article>
            <article className="metric-card admin-metric-card">
              <p className="metric-label">Voice-first</p>
              <h2>{formatCount(stats?.voice_submissions)}</h2>
              <p className="metric-helper">Voice-only final submissions</p>
            </article>
            <article className="metric-card admin-metric-card">
              <p className="metric-label">Avg. voice attempts</p>
              <h2>{stats?.voice_attempts_avg ?? "—"}</h2>
              <p className="metric-helper">Average attempts per voice session</p>
            </article>
            <article className="metric-card admin-metric-card">
              <p className="metric-label">Integration time</p>
              <h2>{formatMinutes(stats?.integration_time_avg_minutes)}</h2>
              <p className="metric-helper">Avg. time to first submission</p>
            </article>
          </div>

          <div className="admin-insights-grid">
            <section className="panel admin-insight-card">
              <div className="split-head">
                <div>
                  <h2>Submission Mode Mix</h2>
                  <p>Voice vs typing usage share across final submissions.</p>
                </div>
              </div>
              <div className="admin-progress-list">
                <div className="admin-progress-item">
                  <div className="admin-progress-row">
                    <span>Voice</span>
                    <strong>{formatPercent(stats?.mode_share_voice_pct ?? stats?.completion_rate_voice_pct)}</strong>
                  </div>
                  <div className="progress-shell"><div className="progress-bar" style={{ width: `${Math.min(100, Number(stats?.mode_share_voice_pct ?? stats?.completion_rate_voice_pct ?? 0))}%` }} /></div>
                </div>
                <div className="admin-progress-item">
                  <div className="admin-progress-row">
                    <span>Typing</span>
                    <strong>{formatPercent(stats?.mode_share_typing_pct ?? stats?.completion_rate_typing_pct)}</strong>
                  </div>
                  <div className="progress-shell"><div className="progress-bar admin-progress-bar--typing" style={{ width: `${Math.min(100, Number(stats?.mode_share_typing_pct ?? stats?.completion_rate_typing_pct ?? 0))}%` }} /></div>
                </div>
              </div>
            </section>

            <section className="panel admin-insight-card">
              <div className="split-head">
                <div>
                  <h2>Voice quality</h2>
                  <p>How often validation rejects a voice-extracted value.</p>
                </div>
              </div>
              <div className="admin-insight-stack">
                <div className="admin-insight-row">
                  <span>Validation error rate</span>
                  <strong>{formatPercent(stats?.voice_validation_error_rate_pct)}</strong>
                </div>
                <div className="admin-insight-row">
                  <span>Estimated WER</span>
                  <strong>{formatPercent(stats?.voice_wer_estimate_pct)}</strong>
                </div>
                <div className="admin-insight-row">
                  <span>Median integration time</span>
                  <strong>{formatMinutes(stats?.integration_time_p50_minutes)}</strong>
                </div>
                <div className="admin-insight-row">
                  <span>Positive sentiment</span>
                  <strong>{formatCount(stats?.sentiment?.positive)}</strong>
                </div>
                <div className="admin-insight-row">
                  <span>Negative sentiment</span>
                  <strong>{formatCount(stats?.sentiment?.negative)}</strong>
                </div>
              </div>
            </section>
          </div>

          <section className="panel">
            <div className="split-head">
              <div>
                <h2>Users</h2>
                <p>Team activity and created forms summary.</p>
              </div>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Email</th>
                    <th>Created forms</th>
                    <th>Submitted</th>
                    <th>Drafts</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((user) => (
                    <tr key={user.id}>
                      <td>{user.name || "-"}</td>
                      <td>{user.email}</td>
                      <td>{user.created_forms_count || 0}</td>
                      <td>{user.submitted_count || 0}</td>
                      <td>{user.draft_count || 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel">
            <div className="split-head">
              <div>
                <h2>Submissions JSON</h2>
                <p>Inspect submitted payloads and field values.</p>
              </div>
            </div>
            {submissions.length === 0 ? (
              <p>No submissions available.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Form</th>
                      <th>User</th>
                      <th>Submitted</th>
                      <th>View</th>
                    </tr>
                  </thead>
                  <tbody>
                    {submissions.map((item, index) => (
                      <tr key={`${item.user_id || "u"}-${item.submitted_at || index}`}>
                        <td>{item.form_name || "Untitled Form"}</td>
                        <td>{item.user_email || item.user_name || "-"}</td>
                        <td>{item.submitted_at || "-"}</td>
                        <td>
                          <button type="button" className="ghost-btn" onClick={() => setViewing(item)}>
                            View JSON
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {viewing ? (
        <div className="modal-backdrop" onClick={() => setViewing(null)} role="presentation">
          <div className="modal-card" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
            <div className="split-head">
              <div>
                <h2>Submission JSON</h2>
                <p>{viewing.form_name || "Untitled Form"}</p>
              </div>
              <button className="ghost-btn" type="button" onClick={() => setViewing(null)}>
                Close
              </button>
            </div>
            <textarea
              readOnly
              rows={16}
              value={JSON.stringify(viewing.submitted_data || {}, null, 2)}
            />
          </div>
        </div>
      ) : null}
    </section>
  );
}
