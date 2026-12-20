const { BOGOTA_TODAY_SQL } = require("../utils/date");

const DISABLE_REASON = "Deshabilitacion automatica al atender vencimiento";
const LEGACY_RELEASE_REASON = "Liberacion automatica al marcar vencimiento como atendido";

async function suspendExpirationLinks(conn, subscriptionId, adminUserId) {
    await conn.query(
        `UPDATE credential_links
            SET revoked_at = UTC_TIMESTAMP(), revoked_by_user_id = ?, expiration_suspended = 1
          WHERE subscription_id = ? AND revoked_at IS NULL`,
        [adminUserId || null, subscriptionId]
    );
}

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
              WHERE subscription_id = ? AND reason IN (?, ?)
              LIMIT 1`,
            [subscriptionId, DISABLE_REASON, LEGACY_RELEASE_REASON]
        );
        if (releaseRows.length) {
            throw httpError("La suscripcion ya fue finalizada y el perfil quedo deshabilitado; este vencimiento no se puede desmarcar.", 409, "PROFILE_DISABLED");
        }

        await conn.query(
            `UPDATE subscriptions
                SET is_attended = 0, expiration_hidden_at = NULL
              WHERE id = ?`,
            [subscriptionId]
        );
        return { isAttended: false, profileDisabled: false, alreadyAttended: false };
    }

    if (String(subscription.status).toLowerCase() === "cancelled") {
        throw httpError("La suscripcion esta cancelada; no se puede deshabilitar desde Vencimientos.", 409, "SUBSCRIPTION_CANCELLED");
    }

    const accountId = Number(subscription.platform_account_id || 0) || null;
    if (!accountId) {
        const wasAttended = Number(subscription.is_attended) === 1;
        await conn.query(
            `UPDATE subscriptions
                SET status = 'expired',
                    is_attended = 1,
                    expiration_hidden_at = COALESCE(expiration_hidden_at, UTC_TIMESTAMP())
              WHERE id = ?`,
            [subscriptionId]
        );
        await suspendExpirationLinks(conn, subscriptionId, adminUserId);
        return { isAttended: true, profileDisabled: false, alreadyAttended: wasAttended };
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
            AND COALESCE(is_attended, 0) = 0
            AND id <> ?
          LIMIT 1
          FOR UPDATE`,
        [accountId, subscriptionId]
    );
    if (otherActiveSubscriptions.length) {
        throw httpError("El perfil sigue vinculado a otra suscripcion activa; no se puede cerrar este vencimiento.", 409, "PROFILE_IN_USE");
    }

    const [previousDisableRows] = await conn.query(
        `SELECT id
           FROM account_release_logs
          WHERE subscription_id = ? AND reason IN (?, ?)
          LIMIT 1`,
        [subscriptionId, DISABLE_REASON, LEGACY_RELEASE_REASON]
    );
    if (previousDisableRows.length) {
        await conn.query(
            `UPDATE subscriptions
                SET status = 'expired',
                    is_attended = 1,
                    expiration_hidden_at = COALESCE(expiration_hidden_at, UTC_TIMESTAMP())
              WHERE id = ?`,
            [subscriptionId]
        );
        await suspendExpirationLinks(conn, subscriptionId, adminUserId);
        if (!["inactive", "disabled", "down"].includes(String(account.status || "").toLowerCase())) {
            await conn.query("UPDATE platform_accounts SET status = 'expired' WHERE id = ?", [accountId]);
        }
        return {
            isAttended: true,
            profileDisabled: true,
            disabledAccountId: accountId,
            alreadyAttended: Number(subscription.is_attended) === 1,
        };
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
            DISABLE_REASON,
        ]
    );

    await conn.query(
        `UPDATE subscriptions
            SET status = 'expired',
                is_attended = 1,
                expiration_hidden_at = COALESCE(expiration_hidden_at, UTC_TIMESTAMP())
          WHERE id = ?`,
        [subscriptionId]
    );

    const accountStatus = ["inactive", "disabled", "down"].includes(String(account.status || "").toLowerCase())
        ? account.status
        : "expired";
    await conn.query(
        "UPDATE platform_accounts SET status = ? WHERE id = ?",
        [accountStatus, accountId]
    );
    await suspendExpirationLinks(conn, subscriptionId, adminUserId);

    return {
        isAttended: true,
        profileDisabled: true,
        disabledAccountId: accountId,
        alreadyAttended: Number(subscription.is_attended) === 1,
    };
}

async function reactivateDisabledExpiration(conn, { subscriptionId, adminUserId, publicBaseUrl }) {
    const [subscriptions] = await conn.query(
        `SELECT id, user_id, platform_account_id, status, is_attended, expires_at,
                (DATE(expires_at) >= ${BOGOTA_TODAY_SQL}) AS has_time_remaining
           FROM subscriptions
          WHERE id = ?
          FOR UPDATE`,
        [subscriptionId]
    );
    const subscription = subscriptions[0];
    if (!subscription) throw httpError("Vencimiento no encontrado.", 404);
    if (String(subscription.status).toLowerCase() !== "expired" || Number(subscription.is_attended) !== 1) {
        throw httpError("Solo se puede restaurar una suscripcion deshabilitada desde Vencimientos.", 409, "NOT_RESTORABLE");
    }
    if (!Number(subscription.has_time_remaining)) {
        throw httpError("La vigencia original ya termino; no se puede reactivar esta suscripcion.", 409, "SUBSCRIPTION_EXPIRED");
    }

    const accountId = Number(subscription.platform_account_id || 0) || null;
    if (!accountId) throw httpError("La suscripcion ya no conserva un perfil vinculado.", 409, "ACCOUNT_NOT_FOUND");

    const [releaseRows] = await conn.query(
        `SELECT id, account_id, order_id, order_code, previous_status,
                previous_assigned_to_user_id, previous_expires_at, created_at
           FROM account_release_logs
          WHERE subscription_id = ? AND reason IN (?, ?)
          ORDER BY id DESC
          LIMIT 1
          FOR UPDATE`,
        [subscriptionId, DISABLE_REASON, LEGACY_RELEASE_REASON]
    );
    const release = releaseRows[0];
    if (!release || Number(release.account_id) !== accountId) {
        throw httpError("No existe un registro compatible para restaurar este perfil.", 409, "DISABLE_RECORD_NOT_FOUND");
    }
    const previousStatus = String(release.previous_status || "").toLowerCase();
    if (!new Set(["assigned", "sold"]).has(previousStatus)) {
        throw httpError("El perfil no estaba asignado antes de deshabilitarlo; requiere revision manual.", 409, "PREVIOUS_STATE_UNAVAILABLE");
    }

    const [accounts] = await conn.query(
        `SELECT id, status, assigned_to_user_id
           FROM platform_accounts
          WHERE id = ?
          FOR UPDATE`,
        [accountId]
    );
    const account = accounts[0];
    if (!account) throw httpError("El perfil vinculado ya no existe en el inventario.", 409, "ACCOUNT_NOT_FOUND");
    const currentAccountStatus = String(account.status || "").toLowerCase();
    if ((currentAccountStatus !== "expired" && currentAccountStatus !== previousStatus)
        || Number(account.assigned_to_user_id || 0) !== Number(release.previous_assigned_to_user_id || 0)) {
        throw httpError("El perfil cambio despues de deshabilitarse; se requiere revision antes de restaurarlo.", 409, "ACCOUNT_CHANGED");
    }

    const [laterReplacements] = await conn.query(
        `SELECT id
           FROM account_replacement_logs
          WHERE old_account_id = ? AND created_at >= ?
          LIMIT 1
          FOR UPDATE`,
        [accountId, release.created_at]
    );
    if (laterReplacements.length) {
        throw httpError("Este perfil fue reemplazado despues de deshabilitarse; no se puede reactivar.", 409, "PROFILE_REPLACED");
    }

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
        throw httpError("El perfil ya esta vinculado a otra suscripcion activa.", 409, "PROFILE_IN_USE");
    }

    const [links] = await conn.query(
        `SELECT id, token, revoked_at, expiration_suspended
           FROM credential_links
          WHERE subscription_id = ? AND (revoked_at IS NULL OR expiration_suspended = 1)
          ORDER BY id DESC
          LIMIT 1
          FOR UPDATE`,
        [subscriptionId]
    );
    const link = links[0];
    if (!link?.token) {
        throw httpError("El enlace original ya no está disponible. No se generó otro; requiere revisión manual.", 409, "ORIGINAL_LINK_MISSING");
    }
    if (Number(link.expiration_suspended) === 1) {
        await conn.query(
            `UPDATE credential_links
                SET revoked_at = NULL, revoked_by_user_id = NULL, expiration_suspended = 0
              WHERE id = ? AND subscription_id = ? AND expiration_suspended = 1`,
            [link.id, subscriptionId]
        );
    }
    const token = link.token;

    const [subscriptionUpdate] = await conn.query(
        `UPDATE subscriptions
            SET status = 'active', is_attended = 0, expiration_hidden_at = NULL
          WHERE id = ? AND status = 'expired' AND is_attended = 1`,
        [subscriptionId]
    );
    if (Number(subscriptionUpdate?.affectedRows || 0) !== 1) {
        throw httpError("La suscripcion cambio durante la restauracion; actualiza e intenta nuevamente.", 409, "SUBSCRIPTION_CHANGED");
    }

    if (currentAccountStatus === "expired") {
        const [accountUpdate] = await conn.query(
            `UPDATE platform_accounts
                SET status = ?
              WHERE id = ? AND status = 'expired'`,
            [previousStatus, accountId]
        );
        if (Number(accountUpdate?.affectedRows || 0) !== 1) {
            throw httpError("El perfil cambio durante la restauracion; actualiza e intenta nuevamente.", 409, "ACCOUNT_CHANGED");
        }
    }

    const baseUrl = String(publicBaseUrl || process.env.PUBLIC_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
    return {
        isAttended: false,
        profileReactivated: true,
        subscriptionId,
        accountId,
        expiresAt: subscription.expires_at,
        credentialUrl: `${baseUrl}/s/${token}`,
    };
}

module.exports = { attendExpiration, reactivateDisabledExpiration, DISABLE_REASON, LEGACY_RELEASE_REASON };
