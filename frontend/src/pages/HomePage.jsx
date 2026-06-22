import { motion } from "framer-motion";
import { Link } from "react-router-dom";
import { Mic, Check, Zap, Users, FileText, BarChart3, ArrowRight } from "lucide-react";
import { useState, useEffect } from "react";

// ─── ANIMATION VARIANTS ───
const fadeUp = {
  initial: { opacity: 0, y: 24 },
  animate: { opacity: 1, y: 0 },
};

const fadeIn = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
};

const slideInLeft = {
  initial: { opacity: 0, x: -32 },
  animate: { opacity: 1, x: 0 },
};

const slideInRight = {
  initial: { opacity: 0, x: 32 },
  animate: { opacity: 1, x: 0 },
};

const stagger = {
  animate: { transition: { staggerChildren: 0.1 } },
};

const pulse = {
  animate: {
    scale: [1, 1.05, 1],
    transition: { duration: 2, repeat: Infinity, ease: "easeInOut" },
  },
};

const micPulse = {
  animate: {
    boxShadow: [
      "0 0 0 0 rgba(14,165,164,0.7)",
      "0 0 0 24px rgba(14,165,164,0)",
    ],
    transition: { duration: 1.5, repeat: Infinity, ease: "easeOut" },
  },
};

const float = {
  animate: {
    y: [0, -12, 0],
    transition: { duration: 3.5, repeat: Infinity, ease: "easeInOut" },
  },
};

// ─── DEMO FORM FIELDS (Mock Data) ───
const FORM_FIELDS = [
  { id: 1, label: "Full Name", value: "John Doe", filled: false },
  { id: 2, label: "Email", value: "user@example.com", filled: false },
  { id: 3, label: "Phone", value: "9876543210", filled: false },
  { id: 4, label: "Company", value: "Acme Corp", filled: false },
];

// ─── INTERACTIVE DEMO COMPONENT ───
function InteractiveDemo() {
  const [step, setStep] = useState(0);
  const [fields, setFields] = useState(FORM_FIELDS);
  const [isAutoPlay, setIsAutoPlay] = useState(true);

  useEffect(() => {
    if (!isAutoPlay) return;

    const timer = setInterval(() => {
      setStep((prev) => {
        const next = (prev + 1) % (fields.length + 1);
        if (next > 0 && next <= fields.length) {
          setFields((f) =>
            f.map((field, i) => (i < next ? { ...field, filled: true } : field))
          );
        } else {
          setFields(FORM_FIELDS);
        }
        return next;
      });
    }, 1200);

    return () => clearInterval(timer);
  }, [isAutoPlay, fields.length]);

  return (
    <div className="demo-container">
      {/* Mic and transcription area */}
      <div className="demo-input-area">
        <motion.div
          className="demo-mic-icon"
          animate={isAutoPlay ? micPulse.animate : {}}
        >
          <Mic size={24} color="#0ea5a4" />
        </motion.div>
        <div className="demo-transcript">
          <p className="demo-transcript-label">Listening...</p>
          {isAutoPlay && (
            <motion.p
              className="demo-transcript-text"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              key={step}
            >
              "{fields.slice(0, step).map((f) => f.value).join(", ")}"
            </motion.p>
          )}
        </div>
      </div>

      {/* Form fields visualization */}
      <div className="demo-form-fields">
        {fields.map((field, idx) => (
          <motion.div
            key={field.id}
            className={`demo-form-field ${field.filled ? "filled" : ""}`}
            layout
          >
            <label>{field.label}</label>
            <div className="demo-field-value">
              {field.filled ? (
                <motion.span
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.3 }}
                >
                  {field.value}
                </motion.span>
              ) : (
                <span className="demo-field-placeholder">—</span>
              )}
              {field.filled && (
                <motion.span
                  className="demo-field-checkmark"
                  initial={{ scale: 0 }}
                  animate={{ scale: 1 }}
                  transition={{ duration: 0.2 }}
                >
                  <Check size={16} />
                </motion.span>
              )}
            </div>
          </motion.div>
        ))}
      </div>

      {/* Navigation */}
      <div className="demo-controls">
        <button
          className="demo-nav-btn"
          onClick={() => {
            setIsAutoPlay(!isAutoPlay);
            if (step === fields.length) {
              setStep(0);
              setFields(FORM_FIELDS);
            }
          }}
        >
          {isAutoPlay ? "Pause" : step === 0 ? "Play" : "Reset"}
        </button>
      </div>
    </div>
  );
}

// ─── HOW IT WORKS CAROUSEL ───
function HowItWorks() {
  const [activeStep, setActiveStep] = useState(0);

  const steps = [
    {
      title: "Speak",
      description: "Say the information naturally",
      icon: Mic,
      color: "#0ea5a4",
    },
    {
      title: "AI Processing",
      description: "Intelligent transcription & mapping",
      icon: Zap,
      color: "#8b5cf6",
    },
    {
      title: "Auto-Fill",
      description: "Fields populate instantly",
      icon: Check,
      color: "#10b981",
    },
  ];

  useEffect(() => {
    const timer = setInterval(() => {
      setActiveStep((prev) => (prev + 1) % steps.length);
    }, 4000);
    return () => clearInterval(timer);
  }, [steps.length]);

  return (
    <div className="how-it-works-container">
      <div className="how-it-works-content">
        {/* Step indicators */}
        <div className="how-it-works-dots">
          {steps.map((_, idx) => (
            <motion.button
              key={idx}
              className={`how-it-works-dot ${idx === activeStep ? "active" : ""}`}
              onClick={() => setActiveStep(idx)}
              animate={{
                scale: idx === activeStep ? 1.2 : 1,
                backgroundColor: idx === activeStep ? steps[idx].color : "#e5e7eb",
              }}
              transition={{ duration: 0.25 }}
            />
          ))}
        </div>

        {/* Central animated demo area */}
        <div className="how-it-works-demo">
          <motion.div
            key={activeStep}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -16 }}
            transition={{ duration: 0.4 }}
            className="how-it-works-step"
          >
            {(() => {
              const step = steps[activeStep];
              const Icon = step.icon;

              return (
                <>
                  <motion.div
                    className="how-it-works-icon"
                    style={{ color: step.color }}
                    animate={{ scale: [1, 1.08, 1] }}
                    transition={{ duration: 2, repeat: Infinity }}
                  >
                    <Icon size={56} />
                  </motion.div>
                  <h3 className="how-it-works-title">{step.title}</h3>
                  <p className="how-it-works-desc">{step.description}</p>

                  {/* Visual demo for each step */}
                  <div className="how-it-works-visual">
                    {activeStep === 0 && (
                      <motion.div
                        className="visual-waveform"
                        animate={{ opacity: [0.5, 1, 0.5] }}
                        transition={{ duration: 1.5, repeat: Infinity }}
                      >
                        {[...Array(12)].map((_, i) => (
                          <motion.span
                            key={i}
                            style={{ height: `${Math.random() * 60 + 20}px` }}
                            animate={{
                              scaleY: [1, 1.4, 0.8, 1.2, 1],
                            }}
                            transition={{
                              duration: 1.2,
                              repeat: Infinity,
                              delay: i * 0.1,
                            }}
                          />
                        ))}
                      </motion.div>
                    )}
                    {activeStep === 1 && (
                      <motion.div className="visual-processing">
                        {[...Array(3)].map((_, i) => (
                          <motion.div
                            key={i}
                            className="processing-dot"
                            animate={{ scale: [1, 1.3, 1] }}
                            transition={{
                              duration: 0.8,
                              repeat: Infinity,
                              delay: i * 0.2,
                            }}
                          />
                        ))}
                      </motion.div>
                    )}
                    {activeStep === 2 && (
                      <div className="visual-fill">
                        {[...Array(3)].map((_, i) => (
                          <motion.div
                            key={i}
                            className="fill-line"
                            initial={{ scaleX: 0 }}
                            animate={{ scaleX: 1 }}
                            transition={{ duration: 0.5, delay: i * 0.15 }}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </>
              );
            })()}
          </motion.div>
        </div>
      </div>
    </div>
  );
}

// ─── MAIN HOMEPAGE COMPONENT ───
export default function HomePage() {
  const oldFeatures = [
    {
      icon: Mic,
      title: "Hybrid Capture",
      desc: "Use voice, typing, or both in the same form submission journey.",
      color: "#0ea5a4",
      bg: "rgba(14,165,164,0.08)",
    },
    {
      icon: Zap,
      title: "Live Transcription",
      desc: "Fast websocket transcription pipeline with validation-aware field mapping.",
      color: "#8b5cf6",
      bg: "rgba(139,92,246,0.08)",
    },
    {
      icon: BarChart3,
      title: "Operational Controls",
      desc: "Admin dashboard, submission exports, and deletion permissions by design.",
      color: "#f59e0b",
      bg: "rgba(245,158,11,0.08)",
    },
  ];

  const useCases = [
    {
      icon: Users,
      title: "Students",
      desc: "Fill admission & scholarship forms hands-free",
    },
    {
      icon: FileText,
      title: "Job Applications",
      desc: "Complete applications 3x faster with voice",
    },
    {
      icon: BarChart3,
      title: "Surveys & Feedback",
      desc: "Gather insights naturally through conversation",
    },
    {
      icon: Users,
      title: "Business Forms",
      desc: "Streamline customer intake and onboarding",
    },
  ];

  const features = [
    {
      title: "Voice-Powered Filling",
      desc: "Speak your information naturally. Our AI understands context and fills the right fields.",
      image: "🎙️",
    },
    {
      title: "Smart Field Mapping",
      desc: "Intelligent transcription engine maps voice input to form fields with 95%+ accuracy.",
      image: "🧠",
    },
    {
      title: "Lightning-Fast",
      desc: "No more typing. Complete complex forms in seconds instead of minutes.",
      image: "⚡",
    },
  ];

  return (
    <div className="home-root-v2">
      {/* ─── SECTION 0: ORIGINAL HERO (EARLY VERSION) ─── */}
      <section className="home-section-original">
        {/* Animated background blobs */}
        <div className="home-bg" aria-hidden="true">
          <motion.div className="home-blob home-blob--1" animate={{ scale: [1, 1.15, 1], opacity: [0.4, 0.6, 0.4] }} transition={{ duration: 6, repeat: Infinity, ease: "easeInOut" }} />
          <motion.div className="home-blob home-blob--2" animate={{ scale: [1, 1.1, 1], opacity: [0.3, 0.5, 0.3] }} transition={{ duration: 8, repeat: Infinity, ease: "easeInOut", delay: 1 }} />
          <motion.div className="home-blob home-blob--3" animate={{ scale: [1, 1.2, 1], opacity: [0.2, 0.4, 0.2] }} transition={{ duration: 7, repeat: Infinity, ease: "easeInOut", delay: 2 }} />
        </div>

        <div className="home-layout">
          {/* ── Left: Hero text ── */}
          <motion.div
            className="home-hero"
            variants={stagger}
            initial="initial"
            animate="animate"
          >
            <motion.p className="kicker" variants={fadeUp} transition={{ duration: 0.5 }}>
              VOICE-FIRST FORM PLATFORM
            </motion.p>

            <motion.h1 className="home-title" variants={fadeUp} transition={{ duration: 0.55, delay: 0.05 }}>
              Design forms that can{" "}
              <span className="home-title-accent">listen</span>,{" "}
              think, and respond.
            </motion.h1>

            <motion.p className="home-subtitle" variants={fadeUp} transition={{ duration: 0.55, delay: 0.1 }}>
              VoxForm turns spoken input into structured submissions, blends voice and typing,
              and gives your team operational visibility in one place.
            </motion.p>

            <motion.div className="cta-row" variants={fadeUp} transition={{ duration: 0.5, delay: 0.18 }}>
              <Link className="solid-btn home-cta-primary" to="/create">
                <Mic size={16} />
                Create Form
              </Link>
              <Link className="ghost-btn" to="/templates">
                Browse Templates →
              </Link>
            </motion.div>

            {/* Waveform decoration */}
            <motion.div
              className="home-waveform"
              variants={fadeUp}
              transition={{ duration: 0.5, delay: 0.28 }}
            >
              {[3, 6, 9, 12, 8, 14, 10, 6, 11, 7, 13, 9, 5, 8, 12, 7, 10, 6, 9, 4].map((h, i) => (
                <motion.span
                  key={i}
                  className="home-wave-bar"
                  style={{ height: `${h * 2}px` }}
                  animate={{ scaleY: [1, 1.4, 0.7, 1.2, 1] }}
                  transition={{
                    duration: 1.8,
                    repeat: Infinity,
                    delay: i * 0.08,
                    ease: "easeInOut",
                  }}
                />
              ))}
            </motion.div>
          </motion.div>

          {/* ── Right: Floating mic + feature cards ── */}
          <div className="home-right">
            {/* Floating mic visual */}
            <motion.div className="home-mic-wrap" variants={float} animate="animate">
              <div className="home-mic-ring home-mic-ring--outer">
                <motion.div className="home-mic-ring home-mic-ring--inner" variants={pulse} animate="animate" />
              </div>
              <div className="home-mic-icon">
                <Mic size={36} strokeWidth={1.8} color="#fff" />
              </div>
            </motion.div>

            {/* Feature cards */}
            <motion.div
              className="home-features"
              variants={stagger}
              initial="initial"
              animate="animate"
            >
              {oldFeatures.map(({ icon: Icon, title, desc, color, bg }, i) => (
                <motion.article
                  key={title}
                  className="home-feature-card"
                  variants={fadeUp}
                  transition={{ duration: 0.45, delay: 0.15 + i * 0.1 }}
                  whileHover={{ y: -4, boxShadow: "0 8px 28px rgba(15,23,42,0.1)" }}
                >
                  <span className="home-feature-icon" style={{ background: bg, color }}>
                    <Icon size={18} strokeWidth={2} />
                  </span>
                  <div>
                    <h3 className="home-feature-title">{title}</h3>
                    <p className="home-feature-desc">{desc}</p>
                  </div>
                </motion.article>
              ))}
            </motion.div>
          </div>
        </div>
      </section>

      {/* ─── SECTION 2: INTERACTIVE DEMO ─── */}
      <section className="demo-section">
        <div className="demo-section-header">
          <motion.h2
            initial={{ opacity: 0, y: 16 }}
            whileInView={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
            viewport={{ once: true }}
          >
            See It In Action
          </motion.h2>
          <motion.p
            initial={{ opacity: 0, y: 16 }}
            whileInView={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.1 }}
            viewport={{ once: true }}
          >
            Watch as voice input instantly populates form fields
          </motion.p>
        </div>

        <motion.div
          initial={{ opacity: 0, scale: 0.95 }}
          whileInView={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.6 }}
          viewport={{ once: true }}
          className="demo-wrapper"
        >
          <InteractiveDemo />
        </motion.div>
      </section>

      {/* ─── SECTION 3: HOW IT WORKS ─── */}
      <section className="how-it-works-section">
        <div className="how-it-works-header">
          <motion.h2
            initial={{ opacity: 0, y: 16 }}
            whileInView={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
            viewport={{ once: true }}
          >
            How It Works
          </motion.h2>
        </div>
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6 }}
          viewport={{ once: true }}
        >
          <HowItWorks />
        </motion.div>
      </section>

      {/* ─── SECTION 4: TYPING VS VOICE ─── */}
      <section className="comparison-section">
        <div className="comparison-header">
          <motion.h2
            initial={{ opacity: 0, y: 16 }}
            whileInView={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
            viewport={{ once: true }}
          >
            Typing vs Voice
          </motion.h2>
          <motion.p
            initial={{ opacity: 0, y: 16 }}
            whileInView={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.1 }}
            viewport={{ once: true }}
          >
            Experience the dramatic difference in speed and effort
          </motion.p>
        </div>

        <div className="comparison-grid">
          {/* Typing */}
          <motion.div
            className="comparison-card typing"
            initial={{ opacity: 0, x: -24 }}
            whileInView={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.6 }}
            viewport={{ once: true }}
          >
            <div className="comparison-icon">⌨️</div>
            <h3>Traditional Typing</h3>
            <div className="comparison-metrics">
              <div className="metric">
                <span className="metric-value">5-10</span>
                <span className="metric-label">min per form</span>
              </div>
              <div className="metric">
                <span className="metric-value">100+</span>
                <span className="metric-label">keystrokes</span>
              </div>
              <div className="metric">
                <span className="metric-value">Manual</span>
                <span className="metric-label">effort required</span>
              </div>
            </div>
          </motion.div>

          {/* Arrow indicator */}
          <motion.div
            className="comparison-arrow"
            animate={{ x: [0, 8, 0] }}
            transition={{ duration: 2, repeat: Infinity }}
          >
            <ArrowRight size={32} />
          </motion.div>

          {/* Voice */}
          <motion.div
            className="comparison-card voice"
            initial={{ opacity: 0, x: 24 }}
            whileInView={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.6 }}
            viewport={{ once: true }}
          >
            <div className="comparison-icon">🎙️</div>
            <h3>Voice Filling</h3>
            <div className="comparison-metrics">
              <div className="metric highlight">
                <span className="metric-value">60-90</span>
                <span className="metric-label">seconds per form</span>
              </div>
              <div className="metric highlight">
                <span className="metric-value">0</span>
                <span className="metric-label">manual typing</span>
              </div>
              <div className="metric highlight">
                <span className="metric-value">Natural</span>
                <span className="metric-label">conversation</span>
              </div>
            </div>
          </motion.div>
        </div>
      </section>

      {/* ─── SECTION 5: FEATURES ─── */}
      <section className="features-section">
        <div className="features-header">
          <motion.h2
            initial={{ opacity: 0, y: 16 }}
            whileInView={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
            viewport={{ once: true }}
          >
            Smart Features
          </motion.h2>
        </div>

        <div className="features-grid">
          {features.map((feature, idx) => (
            <motion.div
              key={feature.title}
              className={`feature-split ${idx % 2 === 0 ? "even" : "odd"}`}
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: idx * 0.1 }}
              viewport={{ once: true }}
            >
              <div className="feature-text">
                <h3>{feature.title}</h3>
                <p>{feature.desc}</p>
              </div>
              <div className="feature-visual">
                <span className="feature-emoji">{feature.image}</span>
              </div>
            </motion.div>
          ))}
        </div>
      </section>

      {/* ─── SECTION 6: USE CASES ─── */}
      <section className="use-cases-section">
        <div className="use-cases-header">
          <motion.h2
            initial={{ opacity: 0, y: 16 }}
            whileInView={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
            viewport={{ once: true }}
          >
            Works For Everyone
          </motion.h2>
          <motion.p
            initial={{ opacity: 0, y: 16 }}
            whileInView={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.1 }}
            viewport={{ once: true }}
          >
            From students to enterprises, voice-powered forms save time
          </motion.p>
        </div>

        <motion.div
          className="use-cases-grid"
          variants={stagger}
          initial="initial"
          whileInView="animate"
          viewport={{ once: true }}
        >
          {useCases.map((useCase) => {
            const Icon = useCase.icon;
            return (
              <motion.div
                key={useCase.title}
                className="use-case-card"
                variants={fadeUp}
                transition={{ duration: 0.5 }}
                whileHover={{ y: -8, boxShadow: "0 16px 40px rgba(14,165,164,0.12)" }}
              >
                <div className="use-case-icon">
                  <Icon size={28} color="#0ea5a4" />
                </div>
                <h3>{useCase.title}</h3>
                <p>{useCase.desc}</p>
              </motion.div>
            );
          })}
        </motion.div>
      </section>

      {/* ─── SECTION 7: FINAL CTA ─── */}
      <section className="final-cta-section">
        <motion.div
          className="final-cta-content"
          initial={{ opacity: 0, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6 }}
          viewport={{ once: true }}
        >
          <h2>Experience Form Filling Like Never Before</h2>
          <p>Start filling forms with your voice today</p>
          <Link className="btn btn-primary btn-large" to="/templates">
            <Mic size={20} />
            Get Started Now
          </Link>
        </motion.div>
      </section>
    </div>
  );
}
