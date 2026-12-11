import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { motion as Motion } from "framer-motion";
import {
  ArrowRight,
  CheckCircle2,
  CreditCard,
  FileText,
  KeyRound,
  LayoutPanelTop,
  Receipt,
  ShieldCheck,
  Sparkles,
  UserRound,
} from "lucide-react";
import NexeraSurface from "../../components/NexeraSurface";

function formatNumber(value, compact = false) {
  return new Intl.NumberFormat("en-IN", compact ? { notation: "compact", maximumFractionDigits: 1 } : {}).format(value);
}

function clampNumber(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function useCountUp(target, { durationMs = 900, startDelayMs = 150 } = {}) {
  const [value, setValue] = useState(0);

  useEffect(() => {
    const startTime = performance.now() + startDelayMs;
    const safeTarget = Number.isFinite(target) ? target : 0;
    let raf = 0;

    const tick = (now) => {
      const t = clampNumber((now - startTime) / durationMs, 0, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      setValue(Math.round(safeTarget * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs, startDelayMs]);

  return value;
}

function InlineNavbar() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  const navItems = [
    { label: "Metrics", href: "#metrics" },
    { label: "Pricing", href: "#pricing" },
    { label: "More", href: "#more" },
  ];

  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 80);
    window.addEventListener("scroll", handleScroll);
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const closeOnResize = () => {
      if (window.innerWidth >= 768) setMobileOpen(false);
    };
    window.addEventListener("resize", closeOnResize);
    return () => window.removeEventListener("resize", closeOnResize);
  }, [mobileOpen]);

  useEffect(() => {
    document.body.style.overflow = mobileOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [mobileOpen]);

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-all duration-500 ${
        scrolled ? "py-2 px-4 sm:px-6 lg:px-8" : "py-4 px-4 sm:px-6 lg:px-8"
      }`}
    >
      <div className="mx-auto max-w-7xl">
        <Motion.div
          initial={{ y: -20, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
          className={`flex items-center rounded-full px-4 py-2.5 sm:px-5 md:grid md:grid-cols-[1fr_auto_1fr] md:items-center transition-all duration-500 ${
            scrolled
              ? "border border-[var(--border-default)] bg-[var(--bg-primary)]/90 backdrop-blur-xl shadow-[var(--shadow-md)]"
              : "border border-transparent bg-transparent"
          }`}
        >
          <a href="#home" className="group flex items-center gap-2 focus-visible:outline-none md:justify-self-start">
            <span className="flex flex-col leading-none">
              <span className="brand-caps text-[1.15rem] tracking-[0.14em] text-[var(--accent)] transition-colors duration-300 group-hover:text-[var(--accent-hover)]">
                NEXERA
              </span>
            </span>
          </a>

          <div className="hidden md:flex md:items-center md:justify-self-center">
            <nav className="flex items-center gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-1 backdrop-blur-md">
              {navItems.map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  className="rounded-full px-4 py-2 text-xs font-medium tracking-wide text-[var(--text-secondary)] transition-all duration-200 hover:bg-[var(--bg-glass-strong)] hover:text-[var(--text-primary)]"
                >
                  {item.label}
                </a>
              ))}
            </nav>
          </div>

          <div className="ml-auto hidden items-center gap-1 md:ml-0 md:flex md:justify-self-end">
            <Link
              to="/api/home"
              className="ml-3 inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-glass)] px-5 py-2.5 text-xs font-semibold text-[var(--text-primary)] backdrop-blur transition-all duration-200 hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              API Docs
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              to="/login"
              className="ml-3 inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-glass)] px-5 py-2.5 text-xs font-semibold text-[var(--text-primary)] backdrop-blur transition-all duration-200 hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              Login
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              to="/signup"
              className="ml-3 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2.5 text-xs font-semibold text-white transition-all duration-200 hover:bg-[var(--accent-hover)] hover:shadow-[0_0_20px_rgba(30,166,114,0.3)]"
            >
              Sign up
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <button
            type="button"
            aria-label="Toggle menu"
            onClick={() => setMobileOpen((v) => !v)}
            className="ml-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] text-[var(--text-primary)] md:hidden"
          >
            <span className="text-sm font-semibold">{mobileOpen ? "✕" : "☰"}</span>
          </button>
        </Motion.div>

        {mobileOpen && (
          <Motion.div
            initial={{ opacity: 0, y: -14, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.98 }}
            transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
            className="mt-3 rounded-2xl border border-[var(--border-default)] bg-[var(--bg-secondary)]/95 p-5 shadow-[var(--shadow-lg)] backdrop-blur-xl md:hidden"
          >
            <nav className="flex flex-col gap-1">
              {navItems.map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileOpen(false)}
                  className="rounded-xl px-4 py-3 text-sm font-medium text-[var(--text-secondary)] transition-all duration-200 hover:bg-[var(--bg-glass-strong)] hover:text-[var(--text-primary)]"
                >
                  {item.label}
                </a>
              ))}
            </nav>

            <div className="mt-3 h-px bg-[var(--border-subtle)]" />

            <div className="mt-3 grid gap-2">
              <Link
                to="/api/home"
                onClick={() => setMobileOpen(false)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-glass)] px-5 py-3 text-sm font-semibold text-[var(--text-primary)] backdrop-blur transition-all duration-200 hover:border-[var(--accent)] hover:text-[var(--accent)]"
              >
                API Docs <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                to="/login"
                onClick={() => setMobileOpen(false)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-glass)] px-5 py-3 text-sm font-semibold text-[var(--text-primary)] backdrop-blur transition-all duration-200 hover:border-[var(--accent)] hover:text-[var(--accent)]"
              >
                Login <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                to="/signup"
                onClick={() => setMobileOpen(false)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-5 py-3 text-sm font-semibold text-white transition-all duration-200 hover:bg-[var(--accent-hover)]"
              >
                Sign up <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </Motion.div>
        )}
      </div>
    </header>
  );
}

function InlineFooter() {
  return (
    <footer className="relative z-10 px-4 pb-8 pt-4 sm:px-6 lg:px-8 lg:pb-10">
      <div className="mx-auto max-w-7xl rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass-strong)] p-6 shadow-[var(--shadow-md)] backdrop-blur sm:p-8">
        <div className="flex flex-col gap-8 sm:gap-10 md:flex-row md:items-center md:justify-between md:gap-6">
          <div className="flex justify-center md:justify-start">
            <span className="brand-script block text-[2.5rem] leading-none text-[var(--text-primary)] sm:text-[3rem] pt-4">
              WriteSpace
            </span>
          </div>

          <nav aria-label="Footer" className="flex flex-wrap items-center justify-center gap-4 text-sm text-[var(--text-secondary)]">
            <Link to="/api/home" className="transition hover:text-[var(--accent)]">API documentation</Link>
            <a href="/keynivo.html" className="transition hover:text-[var(--accent)]">Keynivo Authenticator</a>
          </nav>
        </div>
      </div>
    </footer>
  );
}

function MetricCard({ metric, index, fadeUp }) {
  const current = useCountUp(metric.value, { durationMs: 1000, startDelayMs: 120 + index * 60 });
  const Icon = metric.icon;

  return (
    <Motion.div
      custom={index}
      variants={fadeUp}
      initial="hidden"
      whileInView="visible"
      viewport={{ once: true }}
      className="hover-lift rounded-[1.5rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-5 shadow-[var(--shadow-md)] backdrop-blur"
    >
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-[var(--text-secondary)]">{metric.label}</p>
          <div className="mt-3 flex items-baseline gap-1 text-[var(--text-primary)]">
            {metric.prefix ? <span className="text-lg font-semibold">{metric.prefix}</span> : null}
            <span className="text-3xl font-semibold tracking-tight">
              {metric.compact ? formatNumber(current, true) : formatNumber(current)}
            </span>
            {metric.suffix ? <span className="text-lg text-[var(--text-secondary)]">{metric.suffix}</span> : null}
          </div>
          <p className="mt-2 text-xs uppercase tracking-[0.22em] text-[var(--text-muted)]">{metric.cadence}</p>
        </div>
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent)]/12 text-[var(--accent)]">
          <Icon className="h-6 w-6" />
        </span>
      </div>
    </Motion.div>
  );
}

export default function LandingPage() {
  const theme = useMemo(
    () => ({
      "--accent": "#1EA672",
      "--accent-hover": "#28BB82",
      "--accent-glow": "rgba(30,166,114,0.15)",
      "--accent-glow-strong": "rgba(30,166,114,0.25)",
      "--card-hover-shadow": "rgba(30,166,114,0.18)",
      "--border-accent": "rgba(30,166,114,0.3)",
    }),
    []
  );

  const writespaceTheme = useMemo(
    () => ({
      "--accent": "#0d9488",
      "--accent-hover": "#14b8a6",
      "--accent-glow": "rgba(13,148,136,0.15)",
      "--accent-glow-strong": "rgba(13,148,136,0.25)",
      "--card-hover-shadow": "rgba(13,148,136,0.18)",
      "--border-accent": "rgba(13,148,136,0.3)",
    }),
    []
  );

  const fadeUp = {
    hidden: { opacity: 0, y: 26 },
    visible: (i = 0) => ({
      opacity: 1,
      y: 0,
      transition: { duration: 0.65, delay: i * 0.08, ease: "easeOut" },
    }),
  };

  const metrics = [
    { label: "Registered developers", value: 48, icon: UserRound, suffix: "+", cadence: "Current" },
    { label: "Applications onboarded", value: 165, icon: LayoutPanelTop, suffix: "+", cadence: "Current" },
    { label: "Daily token events", value: 825000, icon: Receipt, suffix: "+", cadence: "Projected / day", compact: true },
    { label: "Secure auth journeys", value: 12, icon: Sparkles, suffix: "", cadence: "Core flows" },
  ];

  const pricingTiers = [
    { range: "First 10,000 MAUs", price: "INR 0.40", note: "per monthly active user" },
    { range: "10,001 to 40,000 MAUs", price: "INR 0.30", note: "per monthly active user" },
    { range: "40,001 to 50,000 MAUs", price: "INR 0.20", note: "per monthly active user" },
    { range: "50,001 to 100,000 MAUs", price: "INR 0.15", note: "per monthly active user" },
    { range: "100,001 MAUs and above", price: "INR 0.10", note: "per monthly active user" },
  ];

  const pricingNotes = [
    { title: "Minimum monthly fee", value: "INR 0", desc: "current live billing configuration" },
    { title: "Usage boundary", value: "Per app", desc: "MAU slabs are calculated per active application" },
    { title: "Invoice cycle", value: "5th / 15th", desc: "generated on the 5th, due by the 15th" },
  ];

  const sectionShellClass = "px-4 py-20 sm:px-6 lg:px-8";
  const sectionContainerClass = "mx-auto max-w-7xl";
  const sectionStackClass = "space-y-6";

  return (
    <NexeraSurface>
      <div style={theme} className="flex min-h-screen flex-col">
        <InlineNavbar />

        <main className="relative z-10 flex-grow pt-32">
          <section id="home" className="px-4 pb-20 pt-10 sm:px-6 lg:px-8">
            <div className={sectionContainerClass}>
              <Motion.div initial="hidden" animate="visible" variants={fadeUp} className={sectionStackClass}>
                <div className="hover-lift rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-6 shadow-[var(--shadow-md)] backdrop-blur sm:p-8 lg:grid lg:grid-cols-[0.9fr_1.1fr] lg:items-center lg:gap-12">
                  <div>
                    <p className="section-kicker mb-[60px]">Authentication Infrastructure</p>

                    <div className="mt-6 flex flex-col items-start gap-y-[30px]">
                      <span className="brand-script block text-[2.75rem] font-normal leading-none text-[var(--text-primary)] sm:text-[3.5rem]">
                        WriteSpace
                      </span>
                      <span className="brand-caps block text-[2.25rem] tracking-widest leading-none text-[var(--accent)] sm:text-[3rem]">
                        NEXERA
                      </span>
                    </div>
                  </div>

                  <div className="mt-8 lg:mt-0">
                    <h1 className="text-headline max-w-4xl">
                      Hosted auth, JWT sessions, and developer-managed identity flows built for modern web and mobile products.
                    </h1>

                    <p className="mt-6 max-w-3xl text-base leading-8 text-[var(--text-secondary)] sm:text-lg">
                      Nexera gives product teams a cleaner path to secure login, developer onboarding, role-based access, and application-level auth configuration without reinventing the basics.
                    </p>
                  </div>
                </div>

                <Motion.div
                  initial={{ opacity: 0, y: 24, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ duration: 0.7, delay: 0.15, ease: [0.22, 1, 0.36, 1] }}
                  className="hover-lift overflow-hidden rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] shadow-[var(--shadow-md)] backdrop-blur"
                >
                  <div className="flex flex-col gap-6 border-b border-[var(--border-subtle)] bg-[var(--bg-primary)] px-6 py-5 sm:px-8 lg:flex-row lg:items-center lg:justify-between">
                    <div className="flex items-center gap-3">
                      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent)]/15 text-[var(--accent)]">
                        <FileText className="h-6 w-6" />
                      </span>
                      <div>
                        <p className="text-sm font-semibold text-[var(--text-primary)]">Nexera workflow</p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-glass)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] backdrop-blur transition-all duration-200 hover:border-[var(--accent)] hover:text-[var(--accent)]">
                        JWT ready
                      </span>
                      <span className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-glass)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] backdrop-blur transition-all duration-200 hover:border-[var(--accent)] hover:text-[var(--accent)]">
                        Multi-project
                      </span>
                    </div>
                  </div>

                  <div className="p-6 sm:p-8">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      {[
                        {
                          icon: ShieldCheck,
                          title: "Role-aware access",
                          desc: "Admins and developers work inside separate console experiences with clear access boundaries.",
                        },
                        {
                          icon: KeyRound,
                          title: "Token lifecycle",
                          desc: "Access tokens, refresh rotation, revocation, and session tracking are part of the base system.",
                        },
                        {
                          icon: LayoutPanelTop,
                          title: "Hosted auth setup",
                          desc: "A starting point for login, signup, password reset, and future social-provider flows.",
                        },
                        {
                          icon: CreditCard,
                          title: "Developer onboarding",
                          desc: "Create developer projects, register apps, and prepare the platform for customer-facing integration.",
                        },
                      ].map(({ icon: Icon, title, desc }) => (
                        <div key={title} className="hover-lift min-w-0 rounded-[1.25rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-4 sm:p-5">
                          <div className="flex items-center gap-3">
                            <span className="flex h-10 w-10 flex-none items-center justify-center rounded-2xl bg-[var(--accent)]/12 text-[var(--accent)]">
                              <Icon className="h-5 w-5" />
                            </span>
                            <p className="text-sm font-semibold text-[var(--text-primary)]">{title}</p>
                          </div>
                          <p className="mt-4 text-sm leading-6 text-[var(--text-secondary)]">{desc}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                </Motion.div>
              </Motion.div>
            </div>
          </section>

          {/* <section id="metrics" className={sectionShellClass}>
            <div className={sectionContainerClass}>
              <Motion.div variants={fadeUp} initial="hidden" whileInView="visible" viewport={{ once: true }}>
                <p className="section-kicker">At a Glance</p>
                <h2 className="text-title mt-5">Built for product teams that need auth to be ready early.</h2>
                <p className="mt-5 max-w-2xl text-base leading-8 text-[var(--text-secondary)]">
                  The landing page keeps Billzen’s presentation style, while the numbers below reflect Nexera’s auth-platform direction.
                </p>
              </Motion.div>

              <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {metrics.map((metric, index) => (
                  <MetricCard key={metric.label} metric={metric} index={index} fadeUp={fadeUp} />
                ))}
              </div>
            </div>
          </section> */}

          <section id="pricing" className={sectionShellClass}>
            <div className={sectionContainerClass}>
              <Motion.div variants={fadeUp} initial="hidden" whileInView="visible" viewport={{ once: true }} className={sectionStackClass}>
                <div className="rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-6 shadow-[var(--shadow-md)] backdrop-blur sm:p-8 lg:grid lg:grid-cols-[1fr_1fr] lg:items-center lg:gap-10">
                  <div>
                    <p className="section-kicker">Usage Model</p>
                    <h2 className="text-title mt-5">Pay as you go, built for real product usage.</h2>
                    <p className="mt-5 max-w-2xl text-base leading-8 text-[var(--text-secondary)]">
                      Nexera is better positioned as an infrastructure product that scales with how much authentication,
                      session handling, and application traffic your product actually uses.
                    </p>
                  </div>

                  <div className="mt-8 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-primary)]/55 p-5 lg:mt-0">
                    <p className="text-sm font-semibold text-[var(--text-primary)]">Pay-as-you-go themes</p>
                    <ul className="mt-4 grid gap-3 text-sm text-[var(--text-secondary)] sm:grid-cols-2">
                      {[
                        "Pay by actual auth and session usage",
                        "First 10,000 MAUs use tier 1 pricing",
                        "Invoice billing with no saved-card activation gate",
                        "Scale from one app to many applications",
                      ].map((text) => (
                        <li key={text} className="nexera-bullet-row is-inline">
                          <span className="nexera-bullet-dot" />
                          <span className="leading-6">{text}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                <div className="rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-6 shadow-[var(--shadow-md)] backdrop-blur sm:p-8">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
                    <div>
                      <p className="section-kicker">Pricing</p>
                      <h3 className="text-title mt-5">MAU pricing that gets cheaper as each application grows.</h3>
                    </div>
                    <p className="max-w-xl text-sm leading-7 text-[var(--text-secondary)]">
                      Nexera prices authentication usage by monthly active users per application, so teams can start small and keep the billing model readable as traffic scales.
                    </p>
                  </div>

                  <div className="mt-8 grid gap-4 md:grid-cols-2 xl:grid-cols-5">
                    {pricingTiers.map((tier) => (
                      <div key={tier.range} className="hover-lift rounded-[1.35rem] border border-[var(--border-subtle)] bg-[var(--bg-primary)]/55 p-5">
                        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--text-muted)]">{tier.range}</p>
                        <p className="mt-4 text-2xl font-semibold text-[var(--text-primary)]">{tier.price}</p>
                        <p className="mt-3 text-sm leading-6 text-[var(--text-secondary)]">{tier.note}</p>
                      </div>
                    ))}
                  </div>

                  <div className="mt-5 grid gap-4 md:grid-cols-3">
                    {pricingNotes.map((item) => (
                      <div key={item.title} className="rounded-[1.25rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-5">
                        <p className="text-sm font-semibold text-[var(--text-primary)]">{item.title}</p>
                        <p className="mt-3 text-xl font-semibold text-[var(--accent)]">{item.value}</p>
                        <p className="mt-2 text-sm leading-6 text-[var(--text-secondary)]">{item.desc}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-6 shadow-[var(--shadow-md)] backdrop-blur sm:p-8 lg:grid lg:grid-cols-[1fr_1fr] lg:items-stretch lg:gap-10">
                  <div>
                    <div className="flex items-center gap-3">
                      <p className="section-kicker">Pay-as-you-go model</p>
                      <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.28em] text-[var(--text-muted)]">
                        usage based
                      </span>
                    </div>
                    <h3 className="mt-5 text-2xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-[2rem]">
                      Start lean now and scale pricing with real authentication traffic.
                    </h3>
                    <p className="mt-5 max-w-2xl text-base leading-8 text-[var(--text-secondary)]">
                      The same developer account can expand from one project into multiple applications, domains,
                      environments, and API credentials while billing follows progressive MAU slabs per active application.
                      Invoices are generated monthly, and activation does not require saved card or payment-method details.
                    </p>

                    <div className="mt-8 grid gap-4 md:grid-cols-2">
                      {[
                        {
                          title: "Start small",
                          desc: "Launch with the auth flows you need now and let billing follow monthly active users per application.",
                        },
                        {
                          title: "Invoice-based billing",
                          desc: "Nexera uses monthly invoices, does not block activation on saved card details, and does not store raw card data.",
                        },
                        {
                          title: "Works across many projects",
                          desc: "The same developer account can grow from one project into multiple applications, domains, environments, and API credentials.",
                        },
                        {
                          title: "Per-application MAU slabs",
                          desc: "Usage is priced per active application, so multiple apps are not pooled into one combined MAU total.",
                        },
                      ].map((item) => (
                        <div key={item.title} className="hover-lift rounded-[1.5rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-5 sm:p-6">
                          <p className="text-sm font-semibold text-[var(--text-primary)]">{item.title}</p>
                          <p className="mt-3 text-sm leading-7 text-[var(--text-secondary)]">{item.desc}</p>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="mt-8 flex h-full flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-primary)]/55 p-5 lg:mt-0">
                    <p className="text-sm font-semibold text-[var(--text-primary)]">Explore before you scale</p>
                    <div className="mt-4 space-y-4">
                      {[
                        "Start with a Developer account before higher-volume usage kicks in.",
                        "Apply the first 10,000 MAUs as the tier 1 usage bucket.",
                        "Generate invoices on the 5th and require payment by the 15th.",
                        "Add more apps, domains, and credentials without switching product stories.",
                      ].map((text) => (
                        <div key={text} className="nexera-bullet-row is-compact rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-4">
                          <span className="nexera-bullet-dot" />
                          <p className="m-0 text-sm leading-6 text-[var(--text-secondary)]">{text}</p>
                        </div>
                      ))}
                    </div>

                    <div className="mt-5 rounded-[1.35rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-4">
                      <div className="flex items-center gap-3">
                        <span className="flex h-9 w-9 flex-none items-center justify-center rounded-2xl bg-[var(--accent)]/12 text-[var(--accent)]">
                          <FileText className="h-4 w-4" />
                        </span>
                        <div>
                          <p className="text-sm font-semibold text-[var(--text-primary)]">What to review here</p>
                          <p className="mt-1 text-sm leading-6 text-[var(--text-secondary)]">
                            The docs explain the public auth routes, request bodies, and response patterns before a team wires
                            the first integration.
                          </p>
                        </div>
                      </div>

                      <div className="mt-4 flex flex-wrap gap-2">
                        {["Signup", "Login", "OTP", "Sessions", "Recovery"].map((pill) => (
                          <span
                            key={pill}
                            className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-primary)]/60 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-[var(--text-muted)]"
                          >
                            {pill}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                      <Link
                        to="/login"
                        className="inline-flex items-center justify-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-glass)] px-5 py-3 text-sm font-semibold text-[var(--text-primary)] backdrop-blur transition duration-200 hover:border-[var(--accent)] hover:text-[var(--accent)]"
                      >
                        Login <ArrowRight className="h-4 w-4" />
                      </Link>
                      <Link
                        to="/signup"
                        className="inline-flex items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-5 py-3 text-sm font-semibold text-white transition duration-200 hover:bg-[var(--accent-hover)]"
                      >
                        Sign up <ArrowRight className="h-4 w-4" />
                      </Link>
                    </div>
                  </div>
                </div>
              </Motion.div>
            </div>
          </section>

          <section id="api-docs" className={sectionShellClass}>
            <div className={sectionContainerClass}>
              <Motion.div variants={fadeUp} initial="hidden" whileInView="visible" viewport={{ once: true }}>
                <div className="rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-6 shadow-[var(--shadow-md)] backdrop-blur sm:p-8 lg:grid lg:grid-cols-[0.95fr_1.05fr] lg:items-stretch lg:gap-10">
                  <div className="flex h-full flex-col justify-between">
                    <div>
                      <p className="section-kicker">Documentation</p>
                      <h2 className="text-title mt-5">API Documentation for signup, login, session handling, and recovery.</h2>
                      <p className="mt-5 max-w-2xl text-base leading-8 text-[var(--text-secondary)]">
                        Open the docs to see the route groups, request shapes, and response examples that match the public
                        auth flows in Nexera.
                      </p>
                    </div>

                    <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                      <Link
                        to="/api/home"
                        className="inline-flex items-center justify-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-glass)] px-5 py-3 text-sm font-semibold text-[var(--text-primary)] backdrop-blur transition duration-200 hover:border-[var(--accent)] hover:text-[var(--accent)]"
                      >
                        API Documentation <ArrowRight className="h-4 w-4" />
                      </Link>
                      <Link
                        to="/login"
                        className="inline-flex items-center justify-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-glass)] px-5 py-3 text-sm font-semibold text-[var(--text-primary)] backdrop-blur transition duration-200 hover:border-[var(--accent)] hover:text-[var(--accent)]"
                      >
                        Login <ArrowRight className="h-4 w-4" />
                      </Link>
                    </div>
                  </div>

                  <div className="mt-8 grid gap-4 lg:mt-0">
                    {[
                      {
                        title: "Route groups",
                        desc: "Browse home, signup, login, sessions, verification, and recovery in a fixed docs shell.",
                      },
                      {
                        title: "Request patterns",
                        desc: "See the expected payloads for each public auth path before building the client forms.",
                      },
                      {
                        title: "Response hints",
                        desc: "Use the example responses to shape success states, loading states, and error handling.",
                      },
                    ].map((item) => (
                      <div key={item.title} className="hover-lift rounded-[1.4rem] border border-[var(--border-subtle)] bg-[var(--bg-primary)]/55 p-5">
                        <p className="text-sm font-semibold text-[var(--text-primary)]">{item.title}</p>
                        <p className="mt-3 text-sm leading-7 text-[var(--text-secondary)]">{item.desc}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </Motion.div>
            </div>
          </section>

          <section id="more" className={sectionShellClass}>
            <div className={sectionContainerClass}>
              <div className={sectionStackClass}>
                <Motion.div variants={fadeUp} initial="hidden" whileInView="visible" viewport={{ once: true }} className={sectionStackClass}>
                <div className="rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-6 shadow-[var(--shadow-md)] backdrop-blur sm:p-8">
                  <p className="section-kicker">Why Nexera</p>
                  <h2 className="text-title mt-5">A cleaner auth base than stitching everything together product by product.</h2>
                  <div className="mt-8 grid gap-4 md:grid-cols-2">
                    {[
                      "Separate admin and developer roles from the beginning",
                      "Prepare for social login, custom email templates, and developer branding",
                      "Keep login, signup, reset, and session handling in one service boundary",
                      "Start with web, then extend to mobile and third-party app integrations",
                    ].map((item) => (
                      <div key={item} className="hover-lift rounded-[1.25rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-5">
                        <div className="flex items-start gap-3">
                          <span className="mt-0.5 flex h-9 w-9 flex-none items-center justify-center rounded-2xl bg-[var(--accent)]/12 text-[var(--accent)]">
                            <CheckCircle2 className="h-4 w-4" />
                          </span>
                          <p className="text-sm leading-7 text-[var(--text-secondary)]">{item}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                </Motion.div>

                <div
                  style={writespaceTheme}
                  className="hover-lift hover-lift-fade-border relative overflow-hidden rounded-[2.2rem] border border-[var(--accent)] bg-gradient-to-br from-[var(--bg-glass-strong)] to-[var(--bg-elevated)] p-8 shadow-[0_0_50px_var(--accent-glow)] sm:p-12"
                >
                  <Motion.div
                    variants={fadeUp}
                    initial="hidden"
                    whileInView="visible"
                    viewport={{ once: true }}
                    className="relative z-10 grid gap-10 lg:grid-cols-[1.1fr_0.9fr] lg:items-center"
                  >
                    <div className="absolute -right-28 -top-28 h-72 w-72 rounded-full bg-[var(--accent)] opacity-10 blur-[90px]" />

                    <div>
                      <div className="wss-kicker-pill mb-[20px] inline-flex items-center gap-2 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.28em] text-[var(--accent)] backdrop-blur">
                        <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                        WriteSpace Softwares
                      </div>

                      <h2 className="mt-6 text-title flex flex-col items-start gap-y-[30px]">
                        <span className="brand-script text-[1.4em] text-[var(--text-primary)] font-normal leading-none">
                          WriteSpace
                        </span>
                        <span className="brand-caps tracking-widest text-[var(--accent)] leading-none">SOFTWARES</span>
                      </h2>

                      <h3 className="mt-6 text-title">Integrate Nexera with your app</h3>

                      <p className="mt-5 max-w-xl text-base leading-8 text-[var(--text-secondary)]">
                        Use the API documentation to integrate sign-in flows, configure sessions, and connect your application.
                      </p>

                      <div className="mt-8 flex flex-col gap-4 sm:flex-row">
                        <Link
                          to="/api/home"
                          className="inline-flex items-center justify-center gap-2 rounded-full bg-[var(--text-primary)] px-7 py-3.5 text-sm font-semibold text-[var(--bg-primary)] transition duration-300 hover:-translate-y-0.5 hover:bg-white"
                        >
                          Read the API documentation <ArrowRight className="h-4 w-4" />
                        </Link>
                      </div>
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2">
                      {[
                        { title: "Platform-first products", desc: "Production-minded software foundations built for real daily operations." },
                        { title: "Brand-led execution", desc: "Each product has its own identity while staying consistent inside the WriteSpace ecosystem." },
                        { title: "Deployment-ready direction", desc: "Move faster with productized systems instead of starting from scratch every time." },
                        { title: "Built for growth", desc: "From billing to commerce to auth, the stack is designed to scale with new product ideas." },
                      ].map((item) => (
                        <div
                          key={item.title}
                          className="hover-lift hover-lift-fade-border rounded-[1.4rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-5 backdrop-blur"
                        >
                          <p className="text-sm font-semibold text-[var(--text-primary)]">{item.title}</p>
                          <p className="mt-3 text-sm leading-6 text-[var(--text-secondary)]">{item.desc}</p>
                        </div>
                      ))}
                    </div>
                  </Motion.div>
                </div>
              </div>
            </div>
          </section>
        </main>

        <InlineFooter />
      </div>
    </NexeraSurface>
  );
}
