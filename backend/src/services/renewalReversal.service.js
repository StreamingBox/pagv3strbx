const pool = require("../db");
const { formatDateOnlyBogota, formatStoredDateOnly, toSqlDateTime } = require("../utils/date");
const { normalizeCurrency, sameCurrency } = require("../utils/currency");

function conflict(message) {
    const error = new Error(message);
    error.status = 409;
    return error;
}

function parseSnapshot(value) {
    if (!value) return null;
    if (typeof value === "object") return value;
    try {
        return JSON.parse(String(value));
    } catch {
        return null;
    }
}

function money(value) {
    const amount = Number(value || 0);
    return Number.isFinite(amount) ? Number(amount.toFixed(2)) : 0;
}

function accountStateMatches(row, state) {
    return Number(row.id) === Number(state.id)
        && String(row.status || "") === String(state.status || "")
        && (Number(row.assigned_to_user_id || 0) || null) === (Number(state.assigned_to_user_id || 0) || null)
        && (toSqlDateTime(row.assigned_at) || null) === (toSqlDateTime(state.assigned_at) || null)
        && (toSqlDateTime(row.expires_at) || null) === (toSqlDateTime(state.expires_at) || null);
}

function subscriptionStateMatches(row, state) {
    return formatStoredDateOnly(row.expires_at) === String(state.expires_at || "")
        && String(row.status || "") === String(state.status || "")
        && Number(row.is_attended || 0) === Number(state.is_attended || 0)
        && (toSqlDateTime(row.expiration_hidden_at) || null) === (toSqlDateTime(state.expiration_hidden_at) || null)
        && (Number(row.platform_account_id || 0) || null) === (Number(state.platform_account_id || 0) || null);
}

async function reconstructLegacySnapshots(conn, log, subscription, currentAccounts) {
    const accountId = Number(log.new_account_id || 0);
    if (!accountId || accountId !== Number(log.previous_account_id || 0)) return null;

    const [successors] = await conn.query(
        `SELECT id, previous_account_id, new_account_id, previous_expires_at,
                state_before_json, reversed_at
         FROM subscription_renewal_logs
         WHERE subscription_id = ? AND id > ?
         ORDER BY id ASC
         LIMIT 1
         FOR UPDATE`,
        [log.subscription_id, log.id]
    );
    const successor = successors[0];
    const after = parseSnapshot(successor?.state_before_json);
    if (!successor?.reversed_at || !after?.subscription || !Array.isArray(after.accounts)
        || Number(successor.previous_account_id) !== accountId
        || Number(successor.new_account_id) !== accountId) return null;

    const previousExpiry = log.previous_subscription_expires_at
        ? formatStoredDateOnly(log.previous_subscription_expires_at)
        : formatDateOnlyBogota(log.previous_expires_at);
    const previousAccountExpiry = formatDateOnlyBogota(log.previous_expires_at);
    const renewedExpiry = formatDateOnlyBogota(log.new_expires_at);
    const renewedOn = formatDateOnlyBogota(log.created_at);
    const afterAccount = after.accounts.length === 1 ? after.accounts[0] : null;
    if (!previousExpiry || previousExpiry === "-" || previousExpiry !== previousAccountExpiry
        || !renewedExpiry || renewedExpiry === "-"
        || !renewedOn || renewedOn === "-" || previousExpiry < renewedOn || previousExpiry >= renewedExpiry
        || toSqlDateTime(successor.previous_expires_at) !== toSqlDateTime(log.new_expires_at)
        || formatStoredDateOnly(after.subscription.expires_at) !== renewedExpiry
        || String(after.subscription.status) !== "active"
        || Number(after.subscription.is_attended || 0) !== 0
        || after.subscription.expiration_hidden_at
        || Number(after.subscription.platform_account_id || 0) !== accountId
        || Number(afterAccount?.id || 0) !== accountId
        || toSqlDateTime(afterAccount?.expires_at) !== toSqlDateTime(log.new_expires_at)
        || Number(afterAccount?.assigned_to_user_id || 0) !== Number(log.user_id)
        || !afterAccount?.assigned_at
        || !["assigned", "sold"].includes(String(afterAccount.status || "").toLowerCase())) return null;

    if (!subscriptionStateMatches(subscription, after.subscription)
        || currentAccounts.length !== 1
        || !accountStateMatches(currentAccounts[0], afterAccount)) return null;

    const before = {
        subscription: {
            expires_at: previousExpiry,
            status: "active",
            is_attended: 0,
            expiration_hidden_at: null,
            platform_account_id: accountId,
        },
        accounts: [{
            ...afterAccount,
            expires_at: toSqlDateTime(log.previous_expires_at),
        }],
    };

    return {
        before: { ...before, snapshot_source: "verified_reversed_successor" },
        after: { ...after, snapshot_source: "verified_reversed_successor" },
    };
}

async function reverseSubscriptionRenewal({ conn = pool, renewalLogId, actorUserId }) {
    const [[log]] = await conn.query(
        `SELECT *
         FROM subscription_renewal_logs
         WHERE id = ?
         LIMIT 1
         FOR UPDATE`,
        [renewalLogId]
    );
    if (!log) {
        const error = new Error("No se encontró la renovación indicada.");
        error.status = 404;
        throw error;
    }
    if (log.reversed_at) throw conflict("Esta renovación ya fue devuelta.");

    const [[subscription]] = await conn.query(
        `SELECT id, user_id, platform_account_id, expires_at, status, is_attended, expiration_hidden_at
         FROM subscriptions
         WHERE id = ?
         LIMIT 1
         FOR UPDATE`,
        [log.subscription_id]
    );
    if (!subscription) throw conflict("La suscripción ya no existe; no se modificó el saldo ni el historial.");

    const [laterRenewals] = await conn.query(
        `SELECT id
         FROM subscription_renewal_logs
         WHERE subscription_id = ?
           AND id > ?
           AND reversed_at IS NULL
         ORDER BY id DESC
         LIMIT 1`,
        [log.subscription_id, log.id]
    );
    if (laterRenewals.length) throw conflict("Hay una renovación posterior activa. Devuelve primero la más reciente.");

    let before = parseSnapshot(log.state_before_json);
    let after = parseSnapshot(log.state_after_json);
    const accountIds = [...new Set([log.previous_account_id, log.new_account_id]
        .map(Number).filter((id) => Number.isInteger(id) && id > 0))].sort((a, b) => a - b);
    let currentAccounts = [];
    if (accountIds.length) {
        const [rows] = await conn.query(
            `SELECT id, status, assigned_to_user_id, assigned_at, expires_at
             FROM platform_accounts
             WHERE id IN (${accountIds.map(() => "?").join(",")})
             ORDER BY id
             FOR UPDATE`,
            accountIds
        );
        currentAccounts = rows;
    }

    let reconstructedSnapshots = null;
    if (!before?.subscription || !after?.subscription) {
        reconstructedSnapshots = await reconstructLegacySnapshots(conn, log, subscription, currentAccounts);
        if (!reconstructedSnapshots) {
            throw conflict("Esta renovación antigua no tiene evidencia suficiente para reconstruir su estado anterior. No se modificó el saldo ni la suscripción.");
        }
        ({ before, after } = reconstructedSnapshots);
    }

    if (!subscriptionStateMatches(subscription, after.subscription)) {
        throw conflict("La suscripción cambió después de renovarse. No se aplicó la devolución para proteger los cambios posteriores.");
    }
    const expectedAfterAccounts = Array.isArray(after.accounts) ? after.accounts : [];
    if (expectedAfterAccounts.length !== currentAccounts.length
        || expectedAfterAccounts.some((expected) => {
            const current = currentAccounts.find((row) => Number(row.id) === Number(expected.id));
            return !current || !accountStateMatches(current, expected);
        })) {
        throw conflict("La cuenta cambió después de renovarse. No se aplicó la devolución para proteger el inventario.");
    }

    const previousExpiry = before.subscription.expires_at;
    if (!previousExpiry || previousExpiry === "-") throw conflict("No se pudo recuperar el vencimiento anterior.");

    const [renewalItems] = await conn.query(
        `SELECT oi.id AS order_item_id, oi.order_id, oi.platform_id, oi.price, oi.cost_amount,
                oi.cost_currency, o.created_at AS order_created_at, o.currency AS order_currency
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE oi.order_id = ?
           AND oi.subscription_id = ?
         ORDER BY oi.id
         LIMIT 1
         FOR UPDATE`,
        [log.renewal_order_id, log.subscription_id]
    );
    const item = renewalItems[0] || null;
    const amount = money(log.amount_charged);
    const currency = normalizeCurrency(log.currency || "COP", "COP");
    let walletTransactionId = null;
    let newBalance = null;

    if (amount > 0) {
        const [[walletRow]] = await conn.query(
            "SELECT id, balance, currency FROM wallets WHERE user_id = ? FOR UPDATE",
            [log.user_id]
        );
        let wallet = walletRow;
        if (!wallet && log.wallet_id) {
            throw conflict("No se encontró la billetera original; no se cambió la fecha ni el saldo.");
        }
        if (!wallet) {
            const [walletInsert] = await conn.query(
                "INSERT INTO wallets (user_id, balance, currency) VALUES (?, 0.00, ?)",
                [log.user_id, currency]
            );
            wallet = { id: walletInsert.insertId, balance: 0, currency };
        }
        if (log.wallet_id && Number(wallet.id) !== Number(log.wallet_id)) {
            throw conflict("La billetera asociada cambió desde la renovación; no se aplicó la devolución.");
        }
        if (!sameCurrency(wallet.currency || "COP", currency)) {
            throw conflict("La moneda de la billetera no coincide con la renovación; no se aplicó la devolución.");
        }
        newBalance = money(Number(wallet.balance || 0) + amount);
        await conn.query("UPDATE wallets SET balance = ? WHERE id = ?", [newBalance, wallet.id]);
        const [walletInsert] = await conn.query(
            `INSERT INTO wallet_transactions
                (wallet_id, type, amount, balance_after, reference_type, reference_id, note)
             VALUES (?, 'refund', ?, ?, 'subscription_renewal_refund', ?, ?)`,
            [wallet.id, amount, newBalance, log.id, `Devolución renovación ${log.renewal_order_code}`]
        );
        walletTransactionId = walletInsert.insertId;
    }

    await conn.query(
        `UPDATE subscriptions
         SET expires_at = ?, status = ?, is_attended = ?, expiration_hidden_at = ?, platform_account_id = ?
         WHERE id = ?`,
        [
            previousExpiry,
            before.subscription.status,
            Number(before.subscription.is_attended || 0),
            before.subscription.expiration_hidden_at || null,
            Number(before.subscription.platform_account_id || 0) || null,
            log.subscription_id,
        ]
    );

    for (const account of before.accounts || []) {
        await conn.query(
            `UPDATE platform_accounts
             SET status = ?, assigned_to_user_id = ?, assigned_at = ?, expires_at = ?
             WHERE id = ?`,
            [account.status, account.assigned_to_user_id || null, account.assigned_at || null, account.expires_at || null, account.id]
        );
    }

    let salesAdjustmentId = null;
    const saleAmount = money(item?.price ?? amount);
    if (saleAmount > 0 && item) {
        const [adjustment] = await conn.query(
            `INSERT INTO sales_adjustments
                (adjustment_date, currency, amount, reason, created_by_user_id, applies_to_user_id,
                 source_type, source_id, order_id, order_item_id, platform_id,
                 cost_reversal_amount, cost_reversal_currency, item_count_delta)
             VALUES (?, ?, ?, ?, ?, ?, 'subscription_renewal_refund', ?, ?, ?, ?, ?, ?, -1)`,
            [
                formatDateOnlyBogota(item.order_created_at),
                normalizeCurrency(item.order_currency || currency, currency),
                -saleAmount,
                `Reversa analítica de renovación ${log.renewal_order_code}`,
                actorUserId,
                log.user_id,
                log.id,
                item.order_id,
                item.order_item_id,
                item.platform_id,
                money(item.cost_amount),
                normalizeCurrency(item.cost_currency || item.order_currency || currency, currency),
            ]
        );
        salesAdjustmentId = adjustment.insertId;
    }

    await conn.query(
        `UPDATE subscription_renewal_logs
         SET state_before_json = ?,
             state_after_json = ?,
             reversed_at = UTC_TIMESTAMP(), reversed_by_user_id = ?,
             reversal_wallet_transaction_id = ?, reversal_sales_adjustment_id = ?
         WHERE id = ? AND reversed_at IS NULL`,
        [
            JSON.stringify(before),
            JSON.stringify(after),
            actorUserId,
            walletTransactionId,
            salesAdjustmentId,
            log.id,
        ]
    );

    return {
        renewalLogId: Number(log.id),
        renewalOrderCode: log.renewal_order_code,
        subscriptionId: Number(log.subscription_id),
        previousExpiry,
        refundAmount: amount,
        currency,
        newBalance,
        walletTransactionId,
        salesAdjustmentId,
        snapshotSource: reconstructedSnapshots ? "verified_reversed_successor" : "stored_snapshot",
    };
}

module.exports = { reverseSubscriptionRenewal };
