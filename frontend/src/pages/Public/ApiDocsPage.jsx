import { useEffect, useState } from "react";
import { Navigate, NavLink, Outlet, Link } from "react-router-dom";
import { motion as Motion } from "framer-motion";
import {
  Activity,
  CircleSlash2,
  FileText,
  Fingerprint,
  Globe2,
  KeyRound,
  Link2,
  LogIn,
  Menu,
  Network,
  RefreshCw,
  ServerCog,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserRoundPlus,
  Users,
  X,
} from "lucide-react";
import NexeraSurface from "../../components/NexeraSurface";
import { DOC_GROUPS } from "./apiDocs/config";
import { SECTION_COMPONENTS } from "./apiDocs/sections";

const ICON_MAP = {
  sparkles: Sparkles,
  activity: Activity,
  fileText: FileText,
  fingerprint: Fingerprint,
  userRoundPlus: UserRoundPlus,
  logIn: LogIn,
  keyRound: KeyRound,
  link2: Link2,
  shieldCheck: ShieldCheck,
  users: Users,
  circleSlash2: CircleSlash2,
  refreshCw: RefreshCw,
  trash2: Trash2,
  globe2: Globe2,
  network: Network,
  serverCog: ServerCog,
};

function NavItem({ item, onNavigate }) {
  const Icon = ICON_MAP[item.iconKey] || Sparkles;

  return (
    <li>
      <NavLink
        to={item.to}
        end
        className={({ isActive }) => `nexera-nav-link ${isActive ? "is-active" : ""}`}
        onClick={onNavigate}
      >
        <span className="mr-3 inline-flex h-5 w-5 items-center justify-center text-[var(--accent)]">
          <Icon size={16} strokeWidth={2.1} />
        </span>
        {item.label}
      </NavLink>
    </li>
  );
}

function ApiDocsSidebar({ isOpen, onOpen, onClose }) {
  const closeSidebar = () => onClose();

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }

    const closeOnResize = () => {
      if (window.innerWidth >= 1024) {
        onClose();
      }
    };

    window.addEventListener("resize", closeOnResize);
    return () => window.removeEventListener("resize", closeOnResize);
  }, [isOpen, onClose]);

  useEffect(() => {
    document.body.style.overflow = isOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen]);

  return (
    <>
      <Motion.nav
        className={`nexera-mobile-nav lg:hidden ${isOpen ? "is-hidden" : ""}`}
        initial={{ opacity: 0, x: -10 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
      >
        <button
          type="button"
          className="nexera-nav-icon-button"
          onClick={onOpen}
          aria-label="Open API docs navigation"
          aria-expanded={isOpen}
        >
          <Menu size={22} strokeWidth={2.2} />
        </button>
      </Motion.nav>

      {isOpen ? <div className="nexera-nav-overlay" onClick={closeSidebar} /> : null}

      <Motion.aside
        className={`nexera-sidebar ${isOpen ? "is-open" : ""}`}
        initial={{ opacity: 0.98 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="nexera-nav-header pt-3">
          <div className="nexera-nav-brand">
            <div className="flex flex-col items-center leading-none">
              <span className="brand-script text-[1.25rem] text-[var(--text-primary)] pt-8">WriteSpace</span>
              <span className="brand-caps mt-1 pb-6 pt-1 text-[1.05rem] text-[var(--accent)]">NEXERA</span>
            </div>
            <button
              type="button"
              aria-label="Close menu"
              onClick={closeSidebar}
              className="nexera-nav-close nexera-nav-icon-button lg:hidden"
            >
              <X size={18} strokeWidth={2.2} />
            </button>
          </div>
        </div>

        <div className="nexera-nav-scroll menu-scroll">
          <nav className="nexera-nav-list">
            {DOC_GROUPS.map((group) => (
              <ul key={group.label} className="space-y-2">
                <li className="nexera-nav-section-label">{group.label}</li>
                {group.items.map((item) => (
                  <NavItem key={item.to} item={item} onNavigate={onClose} />
                ))}
              </ul>
            ))}
          </nav>
        </div>

        <div className="nexera-nav-footer pb-3">
          <div className="nexera-nav-footer-panel">
            <div className="grid gap-2">
              <Link
                to="/"
                onClick={onClose}
                className="inline-flex items-center justify-center gap-2 rounded-[0.9rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-3 text-sm font-semibold text-[var(--text-primary)] transition duration-200 hover:border-[var(--accent)] hover:text-[var(--accent)]"
              >
                Home
              </Link>
              <Link
                to="/login"
                onClick={onClose}
                className="inline-flex items-center justify-center gap-2 rounded-[0.9rem] bg-[var(--accent)] px-4 py-3 text-sm font-semibold text-white transition duration-200 hover:bg-[var(--accent-hover)]"
              >
                Login
              </Link>
              <Link
                to="/signup"
                onClick={onClose}
                className="inline-flex items-center justify-center gap-2 rounded-[0.9rem] bg-[var(--accent)] px-4 py-3 text-sm font-semibold text-white transition duration-200 hover:bg-[var(--accent-hover)]"
              >
                Create account
              </Link>
            </div>
          </div>
        </div>
      </Motion.aside>
    </>
  );
}

function getSectionComponent(slug) {
  return SECTION_COMPONENTS[slug] || SECTION_COMPONENTS.home;
}

export function ApiDocsLayout() {
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    document.body.style.overflow = mobileOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [mobileOpen]);

  const closeSidebar = () => setMobileOpen(false);

  return (
    <NexeraSurface forceGrid>
      <div className="nexera-app-shell">
        <ApiDocsSidebar isOpen={mobileOpen} onOpen={() => setMobileOpen(true)} onClose={closeSidebar} />
        <main className="nexera-app-main">
          <Motion.div
            className="nexera-app-content"
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="nexera-app-scroll">
              <Outlet />
            </div>
          </Motion.div>
        </main>
      </div>
    </NexeraSurface>
  );
}

export function ApiDocsHomeRoute() {
  const HomeSection = getSectionComponent("home");
  return <HomeSection />;
}

export function ApiDocsSectionRoute({ slug }) {
  const Section = getSectionComponent(slug);
  return <Section />;
}

export default function ApiDocsRouteRedirect() {
  return <Navigate to="/api/home" replace />;
}
