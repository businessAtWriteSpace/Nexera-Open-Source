import { useEffect, useState } from "react";
import { Activity, ArrowLeft, CreditCard, IndianRupee, Loader2, ReceiptText, RefreshCw, Sparkles } from "lucide-react";
import { useNavigate } from "react-router-dom";
import ConsoleLayout from "../../layouts/ConsoleLayout";
import { useAuth } from "../../context/AuthContext";
import developerApplicationsService from "../../services/developerApplicationsService";
import Button from "../../components/ui/Button";

function Badge({ children, tone = "neutral" }) {
  return <span className={`nexera-badge nexera-badge-${tone}`}>{children}</span>;
}

function formatCurrency(value) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  })
    .format(Number(value || 0))
    .replace(/₹\s?/, "₹ ");
}

function formatNumber(value) {
  return new Intl.NumberFormat("en-IN").format(Number(value || 0));
}

function formatStatus(app) {
  if (!app) {
    return "Not available";
  }

  if (app.serviceStatus === "stopped") {
    return "Stopped";
  }

  if (app.setupStatus === "active") {
    return "Active";
  }

  return app.setupStatus || "Draft";
}

function loadRazorpayCheckoutScript() {
  if (window.Razorpay) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const existingScript = document.querySelector("script[data-razorpay-checkout]");
    if (existingScript) {
      existingScript.addEventListener("load", resolve, { once: true });
      existingScript.addEventListener("error", reject, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.dataset.razorpayCheckout = "true";
    script.onload = resolve;
    script.onerror = reject;
    document.body.appendChild(script);
  });
}

export default function DeveloperApiUsagePage() {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [applications, setApplications] = useState([]);
  const [selectedAppId, setSelectedAppId] = useState("");
  const [usageData, setUsageData] = useState(null);
  const [payingInvoiceId, setPayingInvoiceId] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    let mounted = true;

    async function loadApplications() {
      setLoading(true);
      setError("");

      try {
        const response = await developerApplicationsService.listApplications();
        if (!mounted) {
          return;
        }

        const nextApplications = response.applications || [];
        setApplications(nextApplications);

        const firstAppId = nextApplications[0]?.appId ? String(nextApplications[0].appId) : "";
        setSelectedAppId((current) => current || firstAppId);
      } catch (requestError) {
        if (!mounted) {
          return;
        }

        setError(requestError.response?.data?.error || "Unable to load applications right now.");
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    }

    loadApplications();

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    let mounted = true;

    async function loadUsage() {
      if (!selectedAppId) {
        setUsageData(null);
        return;
      }

      setLoading(true);
      setError("");

      try {
        const response = await developerApplicationsService.getApiUsageOverview(selectedAppId);
        if (!mounted) {
          return;
        }

        setUsageData(response);
      } catch (requestError) {
        if (!mounted) {
          return;
        }

        setError(requestError.response?.data?.error || "Unable to load API usage right now.");
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    }

    loadUsage();

    return () => {
      mounted = false;
    };
  }, [selectedAppId, refreshTick]);

  const application = usageData?.application || applications.find((item) => String(item.appId) === String(selectedAppId)) || null;
  const overview = usageData?.overview || null;
  const periods = usageData?.periods || [];

  async function startInvoicePayment(period) {
    if (!period?.tenantInvoiceId) {
      return;
    }

    setPayingInvoiceId(String(period.tenantInvoiceId));
    setError("");
    setMessage("");

    try {
      await loadRazorpayCheckoutScript();
      const orderResponse = await developerApplicationsService.createBillingInvoicePaymentOrder(
        selectedAppId,
        period.tenantInvoiceId
      );
      if (orderResponse.paid) {
        setMessage("Invoice payment verified.");
        setRefreshTick((current) => current + 1);
        setPayingInvoiceId("");
        return;
      }

      const razorpay = new window.Razorpay({
        key: orderResponse.key,
        order_id: orderResponse.orderId,
        amount: orderResponse.amount,
        currency: orderResponse.currency || "INR",
        name: orderResponse.checkout?.name || "Nexera",
        description: orderResponse.checkout?.description || `Payment for ${period.invoiceNumber || "invoice"}`,
        prefill: orderResponse.checkout?.prefill || {},
        notes: {
          tenant_invoice_id: String(period.tenantInvoiceId),
          invoice_number: period.invoiceNumber || "",
        },
        theme: orderResponse.checkout?.theme || { color: "#1ea672" },
        modal: {
          ondismiss: () => {
            setPayingInvoiceId("");
          },
        },
        handler: async (response) => {
          try {
            await developerApplicationsService.verifyBillingInvoicePayment(selectedAppId, period.tenantInvoiceId, {
              razorpayOrderId: response.razorpay_order_id,
              razorpayPaymentId: response.razorpay_payment_id,
              razorpaySignature: response.razorpay_signature,
            });
            setMessage("Invoice payment verified.");
            setRefreshTick((current) => current + 1);
          } catch (requestError) {
            setError(requestError.response?.data?.error || "Unable to verify invoice payment.");
          } finally {
            setPayingInvoiceId("");
          }
        },
      });

      razorpay.on("payment.failed", (response) => {
        setError(response.error?.description || "Razorpay payment failed.");
        setPayingInvoiceId("");
      });

      razorpay.open();
    } catch (requestError) {
      setError(requestError.response?.data?.error || "Unable to open Razorpay payment.");
      setPayingInvoiceId("");
    }
  }

  return (
    <ConsoleLayout role="developer" email={user?.email} logout={logout}>
      <section className="nexera-dashboard-stack page-enter">
        <div className="nexera-wizard-topbar">
          <Button variant="ghost" onClick={() => navigate("/developer")} className="justify-start">
            <ArrowLeft size={16} />
            Back to Applications
          </Button>
          <div className="nexera-wizard-topbar-actions">
            <Button
              variant="ghost"
              onClick={() => setRefreshTick((current) => current + 1)}
              disabled={!selectedAppId || loading}
            >
              {loading ? <Loader2 className="animate-spin" size={16} /> : <RefreshCw size={16} />}
              Refresh
            </Button>
          </div>
        </div>

        <div className="nexera-dashboard-hero">
          <span className="section-kicker">Developer Console</span>
          <h1 className="nexera-dashboard-title">API Usage</h1>
          <p className="nexera-dashboard-copy">
            Select an application to see current MAUs, live billing amount, and invoice amounts for the last 3 months.
          </p>
        </div>

        {error ? (
          <div className="nexera-console-note border-[rgba(239,68,68,0.25)] bg-[rgba(239,68,68,0.08)] text-red-100">
            <ReceiptText size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        {message ? (
          <div className="auth-error-banner nexera-success-banner">
            <Sparkles size={16} />
            <span>{message}</span>
          </div>
        ) : null}

        {loading ? (
          <div className="nexera-wizard-panel flex items-center gap-3 py-8">
            <Loader2 size={18} className="animate-spin" />
            <span>Loading API usage...</span>
          </div>
        ) : applications.length === 0 ? (
          <div className="nexera-wizard-panel">
            <div className="nexera-console-note">
              <ReceiptText size={16} />
              <span>No applications have been created yet.</span>
            </div>
          </div>
        ) : (
          <>
            <article className="nexera-wizard-panel">
              <div className="nexera-panel-header">
                <div>
                  <span className="section-kicker">Overview</span>
                  <h2 className="nexera-panel-title">{application?.name || "Application"}</h2>
                </div>
                <Badge tone={application?.serviceStatus === "stopped" ? "danger" : "info"}>{formatStatus(application)}</Badge>
              </div>

              <div className="nexera-form-field">
                <span>Application</span>
                <select
                  value={selectedAppId}
                  onChange={(event) => setSelectedAppId(event.target.value)}
                  className="nexera-input"
                >
                  {applications.map((app) => (
                    <option key={app.appId} value={app.appId}>
                      {app.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid gap-3">
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="nexera-console-note">
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="flex items-center gap-2">
                        <Activity size={16} className="shrink-0" />
                        Current MAUs
                      </span>
                      <strong className="text-xl text-[var(--text-primary)]">
                        {formatNumber(overview?.currentMauTotal || 0)}
                      </strong>
                      <span className="nexera-inline-note">{overview?.currentLabel || "Current period"}</span>
                    </div>
                  </div>

                  <div className="nexera-console-note">
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="flex items-center gap-2">
                        <IndianRupee size={16} className="shrink-0" />
                        Current billing amount
                      </span>
                      <strong className="text-xl text-[var(--text-primary)]">
                        {formatCurrency(overview?.currentBillingAmountInr || 0)}
                      </strong>
                      <span className="nexera-inline-note">
                        {overview?.billingExempt ? "Billing exempt" : "Realtime estimate"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="grid gap-3 md:grid-cols-2">
                  <div className="nexera-console-note">
                    <span>Billing timezone</span>
                    <strong>{overview?.billingTimezone || "Asia/Kolkata"}</strong>
                  </div>
                  <div className="nexera-console-note">
                    <span>Setup status</span>
                    <strong>{application?.setupStatus || "Not available"}</strong>
                  </div>
                </div>
              </div>
            </article>

            <article className="nexera-wizard-panel">
              <div className="nexera-panel-header">
                <div>
                  <span className="section-kicker">Monthly usage</span>
                  <h2 className="nexera-panel-title">Last 3 months</h2>
                </div>
                <Badge tone="info">{periods.length} month(s)</Badge>
              </div>

              <div className="grid gap-3">
                {periods.map((period) => (
                  <div key={`${period.billingYear}-${period.billingMonth}`} className="nexera-console-note">
                    <div className="flex flex-col gap-1">
                      <strong className="text-[var(--text-primary)]">{period.label}</strong>
                      <span>
                        MAUs: <strong>{period.mauTotal}</strong>
                      </span>
                      <span>
                        Invoice amount: <strong>{formatCurrency(period.invoiceAmountInr)}</strong>
                      </span>
                    </div>
                    <Badge tone={period.invoiceNumber ? "success" : "neutral"}>
                      {period.invoiceNumber ? period.invoiceStatus || "issued" : "No invoice"}
                    </Badge>
                    {period.tenantInvoiceId && Number(period.outstandingAmountInr || 0) > 0 ? (
                      <div className="nexera-panel-actions">
                        <Button
                          onClick={() => startInvoicePayment(period)}
                          disabled={String(payingInvoiceId) === String(period.tenantInvoiceId)}
                        >
                          {String(payingInvoiceId) === String(period.tenantInvoiceId) ? (
                            <Loader2 className="animate-spin" size={16} />
                          ) : (
                            <CreditCard size={16} />
                          )}
                          Pay Now
                        </Button>
                        <span className="nexera-inline-note">
                          Pay this invoice through Razorpay Checkout.
                        </span>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </article>
          </>
        )}
      </section>
    </ConsoleLayout>
  );
}
