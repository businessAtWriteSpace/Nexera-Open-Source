import { useEffect, useState } from "react";
import { motion as Motion } from "framer-motion";
import { LogOut, Menu, Settings2, UserRound, X } from "lucide-react";
import { NavLink, useNavigate } from "react-router-dom";
import Button from "./ui/Button";

function NavItem({ to, label, onNavigate }) {
  return (
    <li>
      <NavLink
        to={to}
        end={to === "/developer" || to === "/admin"}
        className={({ isActive }) => `nexera-nav-link ${isActive ? "is-active" : ""}`}
        onClick={onNavigate}
      >
        {label}
      </NavLink>
    </li>
  );
}

export default function ConsoleSidebar({ role, email, logout }) {
  const [isOpen, setIsOpen] = useState(false);
  const navigate = useNavigate();

  const brandName = role === "admin" ? "NEXERA ADMIN" : "NEXERA";
  const navItems =
    role === "admin"
      ? [
          { to: "/admin", label: "Dashboard" },
          { to: "/admin/health", label: "Nexera Health" },
        ]
      : [
          { to: "/developer", label: "Applications" },
          { to: "/developer/apps/new", label: "New Application" },
          { to: "/developer/api-usage", label: "API Usage" },
        ];

  useEffect(() => {
    if (!isOpen) return;

    const closeOnResize = () => {
      if (window.innerWidth >= 1024) {
        setIsOpen(false);
      }
    };

    window.addEventListener("resize", closeOnResize);
    return () => window.removeEventListener("resize", closeOnResize);
  }, [isOpen]);

  useEffect(() => {
    document.body.style.overflow = isOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen]);

  const closeSidebar = () => setIsOpen(false);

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
          onClick={() => setIsOpen(true)}
          aria-label="Open navigation menu"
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
              <span className="brand-caps mt-1 pb-6 pt-1 text-[1.05rem] text-[var(--accent)]">{brandName}</span>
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
              <ul className="space-y-2">
                <li className="nexera-nav-section-label">General</li>
                {navItems.map((item) => (
                  <NavItem key={item.to} to={item.to} label={item.label} onNavigate={closeSidebar} />
                ))}
              </ul>
            </nav>
        </div>

        <div className="nexera-nav-footer pb-3">
          <div className="nexera-nav-footer-panel">
            {role === "developer" ? (
              <>
                <Button
                  type="button"
                  onClick={() => {
                    navigate("/developer/profile");
                    closeSidebar();
                  }}
                  className="w-full"
                >
                  <Settings2 size={16} strokeWidth={2.2} />
                  Profile Settings
                </Button>
              </>
            ) : (
              <div className="nexera-user-chip">
                <UserRound size={16} strokeWidth={2.1} />
                <span>{email || "Developer account"}</span>
              </div>
            )}

            <button type="button" className="nexera-logout-button" onClick={logout}>
              <LogOut size={16} strokeWidth={2.2} />
              Logout
            </button>
          </div>
        </div>
      </Motion.aside>
    </>
  );
}
