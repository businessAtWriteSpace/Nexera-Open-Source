const pool = require("../config/db");

async function deleteTenantAccount({ tenantId }) {
  if (!tenantId) {
    throw new Error("Tenant ID is required.");
  }

  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const [tenantRows] = await conn.execute(
      `SELECT tenant_id, name, email
       FROM Tenants
       WHERE tenant_id = ?
       LIMIT 1
       FOR UPDATE`,
      [tenantId]
    );

    const tenant = tenantRows[0] || null;
    if (!tenant) {
      await conn.rollback();
      return null;
    }

    await conn.execute(`DELETE FROM Sessions WHERE tenant_id = ?`, [tenantId]);
    await conn.execute(`DELETE FROM UserIdentities WHERE tenant_id = ?`, [tenantId]);
    await conn.execute(`DELETE FROM PasswordResetTokens WHERE tenant_id = ?`, [tenantId]);
    await conn.execute(`DELETE FROM PendingEmailChanges WHERE tenant_id = ?`, [tenantId]);
    await conn.execute(`DELETE FROM LoginOtpTokens WHERE tenant_id = ?`, [tenantId]);
    await conn.execute(`DELETE FROM VerificationTokens WHERE tenant_id = ?`, [tenantId]);
    await conn.execute(`DELETE FROM SecurityEvents WHERE tenant_id = ?`, [tenantId]);
    await conn.execute(`DELETE FROM WebhookDeliveries WHERE tenant_id = ?`, [tenantId]);
    await conn.execute(`DELETE FROM AuthEvents WHERE tenant_id = ?`, [tenantId]);
    await conn.execute(`DELETE FROM ApplicationWebhooks WHERE tenant_id = ?`, [tenantId]);
    await conn.execute(`DELETE FROM AuditLogs WHERE tenant_id = ?`, [tenantId]);
    await conn.execute(`DELETE FROM Applications WHERE tenant_id = ?`, [tenantId]);
    await conn.execute(`DELETE FROM Tenants WHERE tenant_id = ?`, [tenantId]);

    await conn.commit();

    return {
      deletedTenant: tenant,
    };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function deleteTenantUserAccount({ tenantUserId }) {
  if (!tenantUserId) {
    throw new Error("Tenant user ID is required.");
  }

  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const [userRows] = await conn.execute(
      `SELECT tenant_user_id, tenant_id, app_id, tenant_role_id, name, email
       FROM TenantUsers
       WHERE tenant_user_id = ?
       LIMIT 1
       FOR UPDATE`,
      [tenantUserId]
    );

    const tenantUser = userRows[0] || null;
    if (!tenantUser) {
      await conn.rollback();
      return null;
    }

    await conn.execute(
      `DELETE FROM IssuedTokens
       WHERE tenant_user_id = ?`,
      [tenantUserId]
    );
    await conn.execute(
      `DELETE FROM AuthorizationCodes
       WHERE tenant_user_id = ?`,
      [tenantUserId]
    );
    await conn.execute(
      `DELETE FROM Sessions
       WHERE user_role = 'tenant_user'
         AND user_id = ?`,
      [tenantUserId]
    );
    await conn.execute(
      `DELETE FROM UserIdentities
       WHERE user_role = 'tenant_user'
         AND user_id = ?`,
      [tenantUserId]
    );
    await conn.execute(
      `DELETE FROM PasswordResetTokens
       WHERE user_role = 'tenant_user'
         AND user_id = ?`,
      [tenantUserId]
    );
    await conn.execute(
      `DELETE FROM PendingEmailChanges
       WHERE user_role = 'tenant_user'
         AND user_id = ?`,
      [tenantUserId]
    );
    await conn.execute(
      `DELETE FROM LoginOtpTokens
       WHERE user_role = 'tenant_user'
         AND user_id = ?`,
      [tenantUserId]
    );
    await conn.execute(
      `DELETE FROM VerificationTokens
       WHERE user_role = 'tenant_user'
         AND user_id = ?`,
      [tenantUserId]
    );
    await conn.execute(
      `DELETE FROM SecurityEvents
       WHERE user_role = 'tenant_user'
         AND user_id = ?`,
      [tenantUserId]
    );
    await conn.execute(
      `DELETE FROM SocialIdentityLinkingTransactions
       WHERE user_role = 'tenant_user'
         AND user_id = ?`,
      [tenantUserId]
    );
    await conn.execute(
      `DELETE FROM AuditLogs
       WHERE actor_role = 'tenant_user'
         AND actor_id = ?`,
      [tenantUserId]
    );
    await conn.execute(
      `DELETE FROM AuthEvents
       WHERE actor_role = 'tenant_user'
         AND actor_id = ?`,
      [tenantUserId]
    );
    await conn.execute(
      `DELETE FROM TenantUsers
       WHERE tenant_user_id = ?`,
      [tenantUserId]
    );

    await conn.commit();

    return {
      deletedTenantUser: tenantUser,
    };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

module.exports = {
  deleteTenantAccount,
  deleteTenantUserAccount,
};
