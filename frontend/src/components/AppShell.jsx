import { useEffect, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../AuthContext";
import {
  Home, PlusSquare, Mic, FileText, BarChart2,
  ShieldCheck, LogOut, LogIn, UserPlus, Menu, X
} from "lucide-react";

const navItems = [
  { to: "/", label: "Home", icon: Home },
  { to: "/templates", label: "Templates", icon: FileText },
  { to: "/create", label: "Create", icon: PlusSquare },
  { to: "/fill", label: "Fill", icon: Mic },
  { to: "/forms", label: "Forms", icon: FileText },
  { to: "/submissions", label: "Submissions", icon: BarChart2 },
];

export default function AppShell({ children }) {
  const { isAuthenticated, isAdmin, user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const closeMobileNav = () => setMobileNavOpen(false);

  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname]);

  return (
    <div className="app-shell">
      <header className="topbar">
        {/* Brand */}
        <Link to="/" className="brand" onClick={closeMobileNav}>
          <span className="brand-logo" aria-hidden="true">
            <svg width="28" height="28" viewBox="0 0 28 28" fill="none">
              <rect width="28" height="28" rx="8" fill="url(#brandGrad)" />
              <path d="M8 14c0-3.314 2.686-6 6-6s6 2.686 6 6" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
              <circle cx="14" cy="14" r="2.5" fill="#fff" />
              <path d="M14 16.5v3.5" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
              <defs>
                <linearGradient id="brandGrad" x1="0" y1="0" x2="28" y2="28" gradientUnits="userSpaceOnUse">
                  <stop stopColor="#0ea5e9" />
                  <stop offset="1" stopColor="#0d9488" />
                </linearGradient>
              </defs>
            </svg>
          </span>
          <span className="brand-text">VoxForm</span>
        </Link>

        <button
          type="button"
          className="mobile-nav-toggle"
          aria-label={mobileNavOpen ? "Close navigation" : "Open navigation"}
          aria-expanded={mobileNavOpen}
          onClick={() => setMobileNavOpen((prev) => !prev)}
        >
          {mobileNavOpen ? <X size={18} /> : <Menu size={18} />}
        </button>

        {/* Nav */}
        <nav className={`main-nav${mobileNavOpen ? " main-nav--open" : ""}`}>
          {navItems.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) => `nav-link${isActive ? " nav-link--active" : ""}`}
              onClick={closeMobileNav}
            >
              <Icon size={15} strokeWidth={2} />
              <span>{label}</span>
            </NavLink>
          ))}
          {isAdmin ? (
            <NavLink
              to="/admin-dashboard"
              className={({ isActive }) => `nav-link nav-link--admin${isActive ? " nav-link--active" : ""}`}
              onClick={closeMobileNav}
            >
              <ShieldCheck size={15} strokeWidth={2} />
              <span>Admin</span>
            </NavLink>
          ) : null}

          <div className="mobile-auth-rail">
            {isAuthenticated ? (
              <button
                className="nav-btn nav-btn--ghost"
                onClick={() => {
                  closeMobileNav();
                  logout();
                  navigate("/");
                }}
              >
                <LogOut size={14} strokeWidth={2} />
                <span>Logout</span>
              </button>
            ) : (
              <>
                <Link className="nav-btn nav-btn--ghost" to="/login" onClick={closeMobileNav}>
                  <LogIn size={14} strokeWidth={2} />
                  <span>Login</span>
                </Link>
                <Link className="nav-btn nav-btn--primary" to="/register" onClick={closeMobileNav}>
                  <UserPlus size={14} strokeWidth={2} />
                  <span>Register</span>
                </Link>
              </>
            )}
          </div>
        </nav>

        {/* Auth rail */}
        <div className="auth-rail">
          {isAuthenticated ? (
            <>
              <div className="user-chip" title={user?.email || "Logged in"}>
                {(user?.name || user?.email || "U").slice(0, 1).toUpperCase()}
              </div>
              <button
                className="nav-btn nav-btn--ghost"
                onClick={() => { logout(); navigate("/"); }}
              >
                <LogOut size={14} strokeWidth={2} />
                <span>Logout</span>
              </button>
            </>
          ) : (
            <>
              <Link className="nav-btn nav-btn--ghost" to="/login">
                <LogIn size={14} strokeWidth={2} />
                <span>Login</span>
              </Link>
              <Link className="nav-btn nav-btn--primary" to="/register">
                <UserPlus size={14} strokeWidth={2} />
                <span>Register</span>
              </Link>
            </>
          )}
        </div>
      </header>

      {mobileNavOpen ? <button type="button" className="mobile-nav-backdrop" onClick={closeMobileNav} aria-label="Close menu" /> : null}

      <main className="page-wrap">{children}</main>
    </div>
  );
}
