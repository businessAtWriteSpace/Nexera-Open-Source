import { useAuth } from "../context/AuthContext";

export default function NexeraSurface({ children, forceGrid }) {
  const { isAuthenticated, loading } = useAuth();
  const showGrid = typeof forceGrid === "boolean" ? forceGrid : loading || !isAuthenticated;

  return (
    <div className="billzen-surface nexera-surface">
      <div className="ambient-glow" />
      {showGrid ? <div className="grid-pattern" /> : null}
      <div className="surface-content nexera-shell page-enter min-h-screen">{children}</div>
    </div>
  );
}
