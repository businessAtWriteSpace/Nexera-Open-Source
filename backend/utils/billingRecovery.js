function canRecoverOverdueBilling(session) {
  return (
    session.user_role === "developer" &&
    session.tenant_id != null &&
    String(session.tenant_id) === String(session.user_id) &&
    session.app_id == null &&
    session.tenant_role_id == null &&
    session.tenant_status === "active" &&
    session.tenant_account_status === "active" &&
    session.tenant_service_status === "stopped" &&
    session.tenant_service_stop_reason === "billing" &&
    session.billing_status === "suspended" &&
    session.billing_service_stop_reason === "overdue_invoice"
  );
}

module.exports = { canRecoverOverdueBilling };
