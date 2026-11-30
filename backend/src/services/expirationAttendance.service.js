const RELEASE_REASON = "Liberacion automatica al marcar vencimiento como atendido";

function httpError(message, status, code) {
    const error = new Error(message);
    error.status = status;
    if (code) error.code = code;
    return error;
}

async function attendExpiration(conn, { subscriptionId, adminUserId, isAttended = true }) {
    const [subscriptions] = await conn.query(
        `SELECT id, user_id, platform_id, platform_account_id, status, is_attended
           FROM subscriptions
          WHERE id = ?
          FOR UPDATE`,
        [subscriptionId]
    );
    const subscription = subscriptions[0];
    if (!subscription) throw httpError("Vencimiento no encontrado.", 404);

    if (!isAttended) {
        const [releaseRows] = await conn.query(
            `SELECT id
               FROM account_release_logs
              WHERE subscription_id = ? AND reason = ?
              LIMIT 1`,
            [subscriptionId, RELEASE_REASON]
        );
        if (releaseRows.length) {
            throw httpError("La suscripcion ya fue finalizada y la cuenta quedo fuera de venta; este vencimiento no se puede desmarcar.", 409, "PROFILE_RELEASED");
        }

        await conn.query(
            `UPDATE subscriptions
                SET is_attended = 0, expiration_hidden_at = NULL
              WHERE id = ?`,
            [subscriptionId]
        );
        return { isAttended: false, profileReleased: false, alreadyAttended: false };
    }

    const accountId = Number(subscription.platform_account_id || 0) || null;
    if (!accountId) {
        const wasAttended = Number(subscription.is_attended) === 1;
        await conn.query(
            `UPDATE subscriptions
                SET is_attended = 1,
                    expiration_hidden_at = COALESCE(expiration_hidden_at, UTC_TIMESTAMP())
              WHERE id = ?`,
            [subscriptionId]
        );
        return { isAttended: true, profileReleased: false, alreadyAttended: wasAttended };
    }

    if (String(subscription.status).toLowerCase() === "cancelled") {
        throw httpError("La suscripcion esta cancelada; no se puede liberar desde Vencimientos.", 409, "SUBSCRIPTION_CANCELLED");
    }

    const [accounts] = await conn.query(
        `SELECT id, status, assigned_to_user_id, expires_at
           FROM platform_accounts
          WHERE id = ?
          FOR UPDATE`,
        [accountId]
    );
    const account = accounts[0];
    if (!account) throw httpError("El perfil vinculado ya no existe en el inventario.", 409, "ACCOUNT_NOT_FOUND");

    const [otherActiveSubscriptions] = await conn.query(
        `SELECT id
           FROM subscriptions
          WHERE platform_account_id = ?
            AND status = 'active'
            AND id <> ?
          LIMIT 1
          FOR UPDATE`,
        [accountId, subscriptionId]
    );
    if (otherActiveSubscriptions.length) {
        throw httpError("El perfil sigue vinculado a otra suscripcion activa; no se puede cerrar este vencimiento.", 409, "PROFILE_IN_USE");
    }

    const [orders] = await conn.query(
        `SELECT o.id AS order_id, o.order_code
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
          WHERE oi.subscription_id = ?
          ORDER BY oi.id DESC
          LIMIT 1`,
        [subscriptionId]
    );

    await conn.query(
        `INSERT INTO account_release_logs
            (account_id, subscription_id, order_id, order_code, user_id, admin_user_id,
             previous_status, previous_assigned_to_user_id, previous_expires_at, reason, forced)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        [
            accountId,
            subscriptionId,
            orders[0]?.order_id || null,
            orders[0]?.order_code || null,
            subscription.user_id || null,
            adminUserId || null,
            account.status || null,
            account.assigned_to_user_id || null,
            account.expires_at || null,
            RELEASE_REASON,
        ]
    );

    await conn.query(
        `UPDATE subscriptions
            SET platform_account_id = NULL,
                status = 'expired',
                is_attended = 1,
                expiration_hidden_at = COALESCE(expiration_hidden_at, UTC_TIMESTAMP())
          WHERE id = ?`,
        [subscriptionId]
    );

    const accountStatus = ["inactive", "disabled", "down"].includes(String(account.status || "").toLowerCase())
        ? account.status
        : "expired";
    await conn.query(
        `UPDATE platform_accounts
            SET status = ?, assigned_to_user_id = NULL, assigned_at = NULL
          WHERE id = ?`,
        [accountStatus, accountId]
    );

    return {
        isAttended: true,
        profileReleased: true,
        releasedAccountId: accountId,
        alreadyAttended: Number(subscription.is_attended) === 1,
    };
}

module.exports = { attendExpiration, RELEASE_REASON };
