import { AnimatePresence, motion } from "framer-motion";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AuthProvider } from "./AuthContext";
import AppShell from "./components/AppShell";
import ProtectedRoute from "./components/ProtectedRoute";
import AdminPage from "./pages/AdminPage";
import CreatePage from "./pages/CreatePage";
import FillPage from "./pages/FillPage";
import FormsPage from "./pages/FormsPage";
import HomePage from "./pages/HomePage";
import LoginPage from "./pages/LoginPage";
import NotFoundPage from "./pages/NotFoundPage";
import RegisterPage from "./pages/RegisterPage";
import SubmissionsPage from "./pages/SubmissionsPage";
import TemplatesPage from "./pages/TemplatesPage";

const pageVariants = {
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0, transition: { duration: 0.28, ease: [0.4, 0, 0.2, 1] } },
  exit: { opacity: 0, y: -6, transition: { duration: 0.18, ease: [0.4, 0, 1, 1] } },
};

function AnimatedPage({ children }) {
  return (
    <motion.div
      variants={pageVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      style={{ width: "100%" }}
    >
      {children}
    </motion.div>
  );
}

// Hard-redirect to the backend embed.html — bypasses React routing entirely
// so the standalone form page loads without the app shell.
function EmbedRedirect() {
  const search = window.location.search; // preserve ?form_id=...
  window.location.replace("/embed-form" + search);
  return null;
}

function AppRoutes() {
  const location = useLocation();

  return (
    <AppShell>
      <AnimatePresence mode="wait" initial={false}>
        <Routes location={location} key={location.pathname}>
          <Route path="/" element={<AnimatedPage><HomePage /></AnimatedPage>} />
          <Route path="/login" element={<AnimatedPage><LoginPage /></AnimatedPage>} />
          <Route path="/register" element={<AnimatedPage><RegisterPage /></AnimatedPage>} />
          <Route path="/templates" element={<ProtectedRoute><AnimatedPage><TemplatesPage /></AnimatedPage></ProtectedRoute>} />
          <Route path="/forms" element={<ProtectedRoute><AnimatedPage><FormsPage /></AnimatedPage></ProtectedRoute>} />
          <Route path="/submissions" element={<ProtectedRoute><AnimatedPage><SubmissionsPage /></AnimatedPage></ProtectedRoute>} />
          <Route path="/create" element={<ProtectedRoute><AnimatedPage><CreatePage /></AnimatedPage></ProtectedRoute>} />
          <Route path="/fill" element={<ProtectedRoute><AnimatedPage><FillPage /></AnimatedPage></ProtectedRoute>} />
          <Route path="/admin-dashboard" element={<ProtectedRoute adminOnly><AnimatedPage><AdminPage /></AnimatedPage></ProtectedRoute>} />
          <Route path="/embed" element={<EmbedRedirect />} />
          <Route path="/home" element={<Navigate to="/" replace />} />
          <Route path="*" element={<AnimatedPage><NotFoundPage /></AnimatedPage>} />
        </Routes>
      </AnimatePresence>
    </AppShell>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}
