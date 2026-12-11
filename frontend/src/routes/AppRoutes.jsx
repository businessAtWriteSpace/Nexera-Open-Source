import { useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import LandingPage from "../pages/Public/LandingPage";
import LegalPage from "../pages/Public/LegalPage";
import LoginPage from "../pages/Auth/LoginPage";
import AdminLoginPage from "../pages/Auth/AdminLoginPage";
import SignupPage from "../pages/Auth/SignupPage";
import SignupVerifyPage from "../pages/Auth/SignupVerifyPage";
import ForgotPasswordPage from "../pages/Auth/ForgotPasswordPage";
import ResetPasswordPage from "../pages/Auth/ResetPasswordPage";
import TenantSignupPage from "../pages/Tenant/TenantSignupPage";
import TenantSignupVerifyPage from "../pages/Tenant/TenantSignupVerifyPage";
import TenantLoginOtpPage from "../pages/Tenant/TenantLoginOtpPage";
import AdminHomePage from "../pages/Admin/AdminHomePage";
import AdminHealthPage from "../pages/Admin/AdminHealthPage";
import DeveloperHomePage from "../pages/Developer/DeveloperHomePage";
import DeveloperBillingPage from "../pages/Developer/DeveloperBillingPage";
import DeveloperProfileSettingsPage from "../pages/Developer/DeveloperProfileSettingsPage";
import DeveloperApplicationWizardPage from "../pages/Developer/DeveloperApplicationWizardPage";
import DeveloperApiUsagePage from "../pages/Developer/DeveloperApiUsagePage";
import {
  ApiDocsLayout,
  ApiDocsSectionRoute,
} from "../pages/Public/ApiDocsPage";
import { DOC_NAV_ITEM_ORDER } from "../pages/Public/apiDocs/config";
import PrivacyPolicyModal from "../components/legal/PrivacyPolicyModal";
import TermsAndConditionsModal from "../components/legal/TermsAndConditionsModal";
import { LEGAL_ROUTES } from "../components/legal/legalRoutes";
import { useAuth } from "../context/AuthContext";

function ProtectedRoute({ expectedRole, children }) {
  const location = useLocation();
  const { loading, isAuthenticated, user, refreshUser, clearSession } = useAuth();
  const [checkingSession, setCheckingSession] = useState(false);

  useEffect(() => {
    if (loading || !isAuthenticated) {
      return undefined;
    }

    let active = true;
    setCheckingSession(true);

    refreshUser()
      .catch(() => {
        if (active) {
          clearSession();
        }
      })
      .finally(() => {
        if (active) {
          setCheckingSession(false);
        }
      });

    return () => {
      active = false;
    };
  }, [loading, isAuthenticated, expectedRole, location.pathname, location.search]);

  if (loading || checkingSession) {
    return (
      <div className="loading-screen">
        <div className="loading-card">Loading Nexera...</div>
      </div>
    );
  }

  if (!isAuthenticated) {
    const loginPath =
      expectedRole === "admin" ? "/admin/login" : expectedRole === "tenant_user" ? "/tenant/login" : "/login";
    return <Navigate to={loginPath} replace />;
  }

  if (user?.role !== expectedRole) {
    const homePath =
      user?.role === "admin" ? "/admin" : user?.role === "tenant_user" ? "/" : "/developer";
    return <Navigate to={homePath} replace />;
  }

  if (user.billingRecoveryOnly && location.pathname.replace(/\/$/, "") !== "/developer/billing") {
    return <Navigate to="/developer/billing" replace />;
  }

  return children;
}

function DeveloperAppStepRedirect({ step }) {
  const { appId } = useParams();
  return <Navigate to={`/developer/apps/new?appId=${appId}&step=${step}`} replace />;
}

function LegalModalRoute({ type }) {
  const navigate = useNavigate();
  const closeModal = () => navigate(-1);

  if (type === "privacy") {
    return <PrivacyPolicyModal open onClose={closeModal} />;
  }

  return <TermsAndConditionsModal open onClose={closeModal} />;
}

export default function AppRoutes() {
  const location = useLocation();
  const backgroundLocation = location.state?.backgroundLocation;

  return (
    <>
      <Routes location={backgroundLocation || location}>
        <Route path="/" element={<LandingPage />} />
        <Route path={LEGAL_ROUTES.privacy} element={<LegalPage type="privacy" />} />
        <Route path={LEGAL_ROUTES.terms} element={<LegalPage type="terms" />} />
        <Route path={LEGAL_ROUTES.termsOfService} element={<LegalPage type="terms" />} />
        <Route path={LEGAL_ROUTES.dataDeletion} element={<LegalPage type="dataDeletion" />} />
        <Route path="/api" element={<ApiDocsLayout />}>
          <Route index element={<Navigate to="home" replace />} />
          <Route path="public-auth" element={<Navigate to="signup" replace />} />
          <Route path="local-jwt" element={<Navigate to="jwks" replace />} />
          <Route path="hybrid-mode" element={<Navigate to="revocation-check" replace />} />
          <Route path="developer-integration" element={<Navigate to="integration-api-key-validate" replace />} />
          {DOC_NAV_ITEM_ORDER.map((slug) => (
            <Route key={slug} path={slug} element={<ApiDocsSectionRoute slug={slug} />} />
          ))}
        </Route>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/admin/login" element={<AdminLoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/signup/verify" element={<SignupVerifyPage />} />
        <Route path="/tenant/signup" element={<TenantSignupPage />} />
        <Route path="/tenant/signup/verify" element={<TenantSignupVerifyPage />} />
        <Route path="/tenant/login" element={<TenantLoginOtpPage />} />
        <Route
          path="/admin"
          element={
            <ProtectedRoute expectedRole="admin">
              <AdminHomePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/health"
          element={
            <ProtectedRoute expectedRole="admin">
              <AdminHealthPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/developer"
          element={
            <ProtectedRoute expectedRole="developer">
              <DeveloperHomePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/developer/profile"
          element={
            <ProtectedRoute expectedRole="developer">
              <DeveloperProfileSettingsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/developer/billing"
          element={
            <ProtectedRoute expectedRole="developer">
              <DeveloperBillingPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/developer/api-usage"
          element={
            <ProtectedRoute expectedRole="developer">
              <DeveloperApiUsagePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/developer/apps/new"
          element={
            <ProtectedRoute expectedRole="developer">
              <DeveloperApplicationWizardPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/developer/apps/:appId/roles"
          element={
            <ProtectedRoute expectedRole="developer">
              <DeveloperAppStepRedirect step="roles" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/developer/apps/:appId/email-config"
          element={
            <ProtectedRoute expectedRole="developer">
              <DeveloperAppStepRedirect step="email" />
            </ProtectedRoute>
          }
        />
        {/*
        <Route
          path="/developer/apps/:appId/billing"
          element={
            <ProtectedRoute expectedRole="developer">
              <DeveloperBillingPage />
            </ProtectedRoute>
          }
        />
        */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>

      {backgroundLocation ? (
        <Routes>
          <Route path={LEGAL_ROUTES.privacy} element={<LegalModalRoute type="privacy" />} />
          <Route path={LEGAL_ROUTES.terms} element={<LegalModalRoute type="terms" />} />
          <Route path={LEGAL_ROUTES.termsOfService} element={<LegalModalRoute type="terms" />} />
        </Routes>
      ) : null}
    </>
  );
}
