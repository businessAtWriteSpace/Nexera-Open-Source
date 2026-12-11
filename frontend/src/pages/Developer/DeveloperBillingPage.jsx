import { useEffect, useState } from "react";
import {
  ArrowLeft,
  CircleAlert,
  CreditCard,
  Database,
  Loader2,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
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

function formatPeriod(year, month) {
  if (!year || !month) {
    return "Current month";
  }

  const date = new Date(Date.UTC(Number(year), Number(month) - 1, 1));
  return new Intl.DateTimeFormat("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(date);
}

function serviceTone(app) {
  if (app.serviceStatus === "stopped") return "danger";
  return "success";
}

function serviceLabel(app) {
  if (app.serviceStatus === "stopped") {
    return app.serviceStopReason === "overdue_invoice" ? "Stopped: overdue invoice" : "Stopped";
  }

  return "Ready";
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

export default function DeveloperBillingPage() {
  const navigate = useNavigate();
  const { user, logout, refreshUser } = useAuth();
  const { appId } = useParams();
  const recoveryOnly = user?.billingRecoveryOnly === true;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);
  const [application, setApplication] = useState(null);
  const [billingOverview, setBillingOverview] = useState(null);
  const [payingInvoiceId, setPayingInvoiceId] = useState("");
  const [restoringService, setRestoringService] = useState(false);

  const profile = billingOverview?.profile || null;
  const policy = billingOverview?.policy || null;
  const applications = billingOverview?.applications || [];
  const invoices = billingOverview?.invoices || [];
  const stoppedApps = applications.filter((app) => app.serviceStatus === "stopped");
  const billingSettingsAvailable = policy?.billingSettingsAvailable !== false;
  const outstandingTotal =
    profile?.outstandingAmountInr ??
    invoices.reduce((sum, invoice) => sum + Number(invoice.outstandingAmountInr || 0), 0);

  useEffect(() => {
    let mounted = true;

    async function loadBillingSnapshot() {
      setLoading(true);
      setError("");

      try {
        if (recoveryOnly) {
          const response = await developerApplicationsService.listBillingInvoices(null);
          if (mounted) {
            setBillingOverview(response);
          }
          return;
        }

        const [appResponse, billingResponse] = await Promise.all([
          appId ? developerApplicationsService.getApplication(appId) : Promise.resolve({ application: null }),
          appId
            ? developerApplicationsService.getBillingOverview(appId)
            : developerApplicationsService.getBillingSettingsOverview(),
        ]);

        if (!mounted) {
          return;
        }

        setApplication(appResponse.application);
        setBillingOverview(billingResponse);
      } catch (requestError) {
        if (!mounted) {
          return;
        }
        setError(requestError.response?.data?.error || "Unable to load the billing page.");
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    }

    loadBillingSnapshot();

    return () => {
      mounted = false;
    };
  }, [appId, recoveryOnly, refreshTick]);

  function onInvoicePaid() {
    setMessage("Invoice payment verified.");
    setRefreshTick((current) => current + 1);
    if (recoveryOnly) {
      void refreshUser().catch(() => {});
    }
  }

  async function startInvoicePayment(invoice) {
    setPayingInvoiceId(String(invoice.tenantInvoiceId));
    setError("");
    setMessage("");

    try {
      await loadRazorpayCheckoutScript();
      const orderResponse = await developerApplicationsService.createBillingInvoicePaymentOrder(
        appId || null,
        invoice.tenantInvoiceId
      );
      if (orderResponse.paid) {
        onInvoicePaid();
        setPayingInvoiceId("");
        return;
      }

      const razorpay = new window.Razorpay({
        key: orderResponse.key,
        order_id: orderResponse.orderId,
        amount: orderResponse.amount,
        currency: orderResponse.currency || "INR",
        name: orderResponse.checkout?.name || "Nexera",
        description: orderResponse.checkout?.description || `Payment for ${invoice.invoiceNumber}`,
        prefill: orderResponse.checkout?.prefill || {},
        notes: {
          tenant_invoice_id: String(invoice.tenantInvoiceId),
          invoice_number: invoice.invoiceNumber || "",
        },
        theme: orderResponse.checkout?.theme || { color: "#1ea672" },
        modal: {
          ondismiss: () => {
            setPayingInvoiceId("");
          },
        },
        handler: async (response) => {
          try {
            await developerApplicationsService.verifyBillingInvoicePayment(appId || null, invoice.tenantInvoiceId, {
              razorpayOrderId: response.razorpay_order_id,
              razorpayPaymentId: response.razorpay_payment_id,
              razorpaySignature: response.razorpay_signature,
            });
            onInvoicePaid();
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

  async function restoreService() {
    setRestoringService(true);
    setError("");
    setMessage("");

    try {
      await developerApplicationsService.restoreBillingService(appId || null);
      setMessage("Billing service state refreshed.");
      setRefreshTick((current) => current + 1);
    } catch (requestError) {
      setError(requestError.response?.data?.error || "Unable to restore the service.");
    } finally {
      setRestoringService(false);
    }
  }

  return (
    <ConsoleLayout role="developer" email={user?.email} logout={logout} showNavigation={!recoveryOnly}>
      <section className="nexera-dashboard-stack page-enter">
        <div className="nexera-wizard-topbar">
          {recoveryOnly ? (
            <Button variant="ghost" onClick={logout}>Log out</Button>
          ) : (
            <Button variant="ghost" onClick={() => navigate("/developer")} className="justify-start">
              <ArrowLeft size={16} />
              Back to Applications
            </Button>
          )}
        </div>

        <div className="nexera-dashboard-hero">
          <span className="section-kicker">Developer Console</span>
          <h1 className="nexera-dashboard-title">{recoveryOnly ? "Overdue invoices" : "Billing Settings"}</h1>
          <p className="nexera-dashboard-copy">
            {recoveryOnly
              ? "Your applications are paused. Pay the outstanding invoices to restore service."
              : "View your invoices and pay outstanding balances through Razorpay Checkout."}
          </p>
        </div>

        {error ? (
          <div className="auth-error-banner">
            <CircleAlert size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        {message ? (
          <div className="auth-error-banner nexera-success-banner">
            <Sparkles size={16} />
            <span>{message}</span>
          </div>
        ) : null}

        {!recoveryOnly && stoppedApps.length ? (
          <div className="auth-error-banner nexera-danger-banner">
            <ShieldCheck size={16} />
            <span>
              {stoppedApps.length} application(s) are stopped. Clear overdue invoices to restore usage without
              regenerating API secrets.
            </span>
          </div>
        ) : null}

        {loading ? (
          <article className="nexera-wizard-panel">
            <div className="nexera-loading-panel">
              <Loader2 className="animate-spin" size={18} />
              Loading billing settings...
            </div>
          </article>
        ) : null}

        {!loading && !billingSettingsAvailable ? (
          <article className="nexera-wizard-panel">
            <div className="nexera-panel-header">
              <div>
                <div className="nexera-panel-kicker">Billing</div>
                <h2 className="nexera-panel-title">Billing not required</h2>
              </div>
              <div className="nexera-card-icon">
                <ShieldCheck size={18} />
              </div>
            </div>
            <div className="nexera-console-note">
              <ShieldCheck size={16} />
              <span>This account does not require payment setup. Billing controls are intentionally disabled.</span>
            </div>
          </article>
        ) : null}

        {!loading && billingSettingsAvailable ? (
          <div className="grid gap-4">
            {!recoveryOnly ? (
              <>
                <article className="nexera-wizard-panel">
                  <div className="nexera-panel-header">
                    <div>
                      <div className="nexera-panel-kicker">Status</div>
                      <h2 className="nexera-panel-title">{application?.name || "Billing overview"}</h2>
                    </div>
                    <Badge tone={policy?.paymentRequired ? "warning" : "success"}>
                      {policy?.paymentRequired ? "Payment required" : "Payment optional"}
                    </Badge>
                  </div>

                  <div className="nexera-summary-grid nexera-billing-summary-grid">
                    <div className="nexera-summary-card">
                      <span>Card setup</span>
                      <strong>Not required</strong>
                    </div>
                    <div className="nexera-summary-card">
                      <span>Payment mode</span>
                      <strong>Pay invoice</strong>
                    </div>
                    <div className="nexera-summary-card">
                      <span>Invoices</span>
                      <strong>{invoices.length}</strong>
                    </div>
                    <div className="nexera-summary-card">
                      <span>Outstanding dues</span>
                      <strong>{formatCurrency(outstandingTotal)}</strong>
                    </div>
                  </div>
                </article>

                <article className="nexera-wizard-panel">
                  <div className="nexera-panel-header">
                    <div>
                      <div className="nexera-panel-kicker">No card required</div>
                      <h2 className="nexera-panel-title">Pay after invoice generation</h2>
                    </div>
                    <div className="nexera-card-icon">
                      <ReceiptText size={18} />
                    </div>
                  </div>

                  <div className="nexera-console-note">
                    <ShieldCheck size={16} />
                    <span>
                      Pay an invoice in Razorpay Checkout without saving a payment method in Nexera.
                    </span>
                  </div>
                </article>

                <article className="nexera-wizard-panel">
                  <div className="nexera-panel-header">
                    <div>
                      <div className="nexera-panel-kicker">Applications</div>
                      <h2 className="nexera-panel-title">Billing links</h2>
                    </div>
                    <Badge tone="info">{applications.length} app(s)</Badge>
                  </div>

                  <div className="nexera-billing-app-list">
                    {applications.length ? (
                      applications.map((app) => (
                        <div key={app.appId} className="nexera-billing-app-card">
                          <div>
                            <strong>{app.name}</strong>
                            <p>{app.serviceStopReason === "none" ? app.setupStatus : app.serviceStopReason}</p>
                          </div>
                          <Badge tone={serviceTone(app)}>{serviceLabel(app)}</Badge>
                        </div>
                      ))
                    ) : (
                      <div className="nexera-inline-placeholder">
                        <Database size={16} />
                        <span>No applications have been created yet.</span>
                      </div>
                    )}
                  </div>

                  <div className="nexera-panel-actions">
                    <Button onClick={restoreService} disabled={restoringService} variant="ghost">
                      {restoringService ? <Loader2 className="animate-spin" size={16} /> : <RefreshCw size={16} />}
                      Refresh service state
                    </Button>
                  </div>
                </article>
              </>
            ) : null}

            <article className="nexera-wizard-panel">
              <div className="nexera-panel-header">
                <div>
                  <div className="nexera-panel-kicker">Billing records</div>
                  <h2 className="nexera-panel-title">{recoveryOnly ? "Invoices" : "Invoices and usage"}</h2>
                </div>
                <Badge tone="info">{invoices.length} invoice(s)</Badge>
              </div>

              {!recoveryOnly ? (
                <div className="nexera-console-note">
                  <ReceiptText size={16} />
                  <span>
                    Usage and endpoint counters are aggregated daily. Invoice generation waits for aggregation to finish
                    for the billed month before issuing rows.
                  </span>
                </div>
              ) : null}

              {invoices.length ? (
                <div className="nexera-billing-invoice-list">
                  {invoices.map((invoice) => {
                    const canPayInvoice = invoice.invoiceStatus !== "paid" && Number(invoice.outstandingAmountInr || 0) > 0;

                    return (
                      <div key={invoice.tenantInvoiceId} className="nexera-billing-invoice-card">
                        <div className="nexera-billing-invoice-head">
                          <div>
                            <strong>{invoice.invoiceNumber}</strong>
                            <p>{formatPeriod(invoice.billingYear, invoice.billingMonth)}</p>
                          </div>
                          <Badge tone={invoice.invoiceStatus === "paid" ? "success" : "warning"}>
                            {invoice.invoiceStatus || "issued"}
                          </Badge>
                        </div>
                        <div className="nexera-billing-row">
                          <span>Total</span>
                          <strong>{formatCurrency(invoice.totalAmountInr)}</strong>
                        </div>
                        <div className="nexera-billing-row">
                          <span>Outstanding</span>
                          <strong>{formatCurrency(invoice.outstandingAmountInr)}</strong>
                        </div>
                        {invoice.paymentError ? (
                          <div className="nexera-console-note border-[rgba(239,68,68,0.25)] bg-[rgba(239,68,68,0.08)] text-red-100">
                            <CircleAlert size={16} />
                            <span>{invoice.paymentError}</span>
                          </div>
                        ) : null}
                        {canPayInvoice ? (
                          <div className="nexera-panel-actions">
                            <Button
                              onClick={() => startInvoicePayment(invoice)}
                              disabled={String(payingInvoiceId) === String(invoice.tenantInvoiceId)}
                            >
                              {String(payingInvoiceId) === String(invoice.tenantInvoiceId) ? (
                                <Loader2 className="animate-spin" size={16} />
                              ) : (
                                <CreditCard size={16} />
                              )}
                              Pay now
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="nexera-inline-placeholder">
                  <ReceiptText size={16} />
                  <span>No invoices have been generated yet.</span>
                </div>
              )}
            </article>
          </div>
        ) : null}
      </section>
    </ConsoleLayout>
  );
}
