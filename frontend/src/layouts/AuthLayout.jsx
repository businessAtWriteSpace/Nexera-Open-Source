import { motion as Motion } from "framer-motion";
import { Link } from "react-router-dom";
import NexeraSurface from "../components/NexeraSurface";

export default function AuthLayout({
  title,
  subtitle,
  children,
  footer,
  badge = "Authentication Infrastructure",
}) {
  return (
    <NexeraSurface>
      <div className="nexera-auth-page">
        <div className="nexera-auth-page-frame">
          <div className="auth-back-link-row">
            <Link to="/" className="auth-back-link">
              Nexera
            </Link>
          </div>

          <Motion.div
            className="auth-card"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="auth-card-header">
              <span className="section-kicker">{badge}</span>
              <h1>{title}</h1>
              <p>{subtitle}</p>
            </div>

            <div className="auth-card-body">{children}</div>
            {footer ? <div className="auth-card-footer">{footer}</div> : null}
          </Motion.div>
        </div>
      </div>
    </NexeraSurface>
  );
}
