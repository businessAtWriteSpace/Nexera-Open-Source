import { useAuth } from "../../context/AuthContext";
import ConsoleLayout from "../../layouts/ConsoleLayout";

export default function AdminHomePage() {
  const { user, logout } = useAuth();

  return (
    <ConsoleLayout role="admin" email={user?.email} logout={logout}>
      <section className="nexera-dashboard-hero">
        <span className="section-kicker">Admin Console</span>
        <h1 className="nexera-dashboard-title">Platform oversight</h1>
        <p className="nexera-dashboard-copy">
          Review platform activity, keep an eye on internal operations, and use the left navigation just like the
          Billzen-style dashboard shell.
        </p>
      </section>

      <section className="nexera-dashboard-blank" aria-label="Admin dashboard area" />
    </ConsoleLayout>
  );
}
