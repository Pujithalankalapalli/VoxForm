import { useState } from "react";
import { motion } from "framer-motion";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { loginRequest } from "../services/api";
import { useAuth } from "../AuthContext";

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const params = new URLSearchParams(location.search);
  const next = params.get("next") || "/";

  async function submit(event) {
    event.preventDefault();
    setError("");
    setLoading(true);

    try {
      const payload = await loginRequest(email.trim(), password);
      login(payload.access_token);
      navigate(next, { replace: true });
    } catch (err) {
      setError(err.message || "Login failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-page-wrap">
      <motion.section
        className="panel auth-panel auth-panel--animated"
        initial={{ opacity: 0, y: 16, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
      >
        {/* Header */}
        <div className="auth-panel-header">
          <div className="auth-panel-icon" aria-hidden="true">
            <svg width="32" height="32" viewBox="0 0 32 32" fill="none">
              <rect width="32" height="32" rx="10" fill="url(#loginGrad)" />
              <path d="M9 16c0-3.866 3.134-7 7-7s7 3.134 7 7" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
              <circle cx="16" cy="16" r="2.8" fill="#fff" />
              <path d="M16 18.8v4" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
              <defs>
                <linearGradient id="loginGrad" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
                  <stop stopColor="#0cc8c4" />
                  <stop offset="1" stopColor="#088a87" />
                </linearGradient>
              </defs>
            </svg>
          </div>
          <h1 className="auth-panel-title">Welcome back</h1>
          <p className="auth-panel-sub">Sign in to continue building and managing your voice-powered forms.</p>
        </div>

        {/* Form */}
        <motion.form
          onSubmit={submit}
          className="form-stack"
          initial="hidden"
          animate="show"
          variants={{ hidden: {}, show: { transition: { staggerChildren: 0.07 } } }}
        >
          <motion.label
            variants={{ hidden: { opacity: 0, y: 8 }, show: { opacity: 1, y: 0 } }}
          >
            Email
            <input
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              required
            />
          </motion.label>

          <motion.label
            variants={{ hidden: { opacity: 0, y: 8 }, show: { opacity: 1, y: 0 } }}
          >
            Password
            <input
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              type="password"
              autoComplete="current-password"
              placeholder="••••••••"
              required
            />
          </motion.label>

          {error ? (
            <motion.p
              className="error-text auth-error"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
            >
              {error}
            </motion.p>
          ) : null}

          <motion.div
            variants={{ hidden: { opacity: 0, y: 8 }, show: { opacity: 1, y: 0 } }}
          >
            <button className="solid-btn auth-submit-btn" type="submit" disabled={loading}>
              {loading ? (
                <>
                  <span className="auth-spinner" aria-hidden="true" />
                  Signing in…
                </>
              ) : (
                "Sign In"
              )}
            </button>
          </motion.div>
        </motion.form>

        {/* Register link */}
        <p className="auth-switch">
          Don't have an account?{" "}
          <Link to="/register" className="auth-switch-link">
            Create one free →
          </Link>
        </p>
      </motion.section>
    </div>
  );
}
