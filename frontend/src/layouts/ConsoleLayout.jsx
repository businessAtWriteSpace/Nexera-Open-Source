import { motion as Motion } from "framer-motion";
import NexeraSurface from "../components/NexeraSurface";
import ConsoleSidebar from "../components/ConsoleSidebar";

export default function ConsoleLayout({ role, email, logout, showNavigation = true, children }) {
  return (
    <NexeraSurface>
      <div className="nexera-app-shell">
        {showNavigation ? <ConsoleSidebar role={role} email={email} logout={logout} /> : null}
        <main className="nexera-app-main">
          <Motion.div
            className="nexera-app-content"
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="nexera-app-scroll">{children}</div>
          </Motion.div>
        </main>
      </div>
    </NexeraSurface>
  );
}
