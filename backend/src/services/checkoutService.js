const pool = require("../db");
const { insertCredentialLinkWithRetry } = require("../utils/tokens");
const { makeOrderCode } = require("../utils/orderCode");
const {
    addDaysBogotaDateOnly,
    bogotaDateOnlyToUtcEndOfDay,
    formatDateOnlyBogota,
    toSqlDateTime,
} = require("../utils/date");
const { buildDeliveryMessage } = require("../utils/deliveryMessage");
const { normalizeCurrency, sameCurrency } = require("../utils/currency");
const { findAvailableAccountForPlatform } = require("./platformFallbacks.service");
const { isLiteChannel } = require("../utils/salesChannel");
const { schedulePlatformStockAlertCheck } = require("./stockAlertMonitor.service");
const {
    reserveCheckoutIdempotency,
    completeCheckoutIdempotency,
    failCheckoutIdempotency,
} = require("./checkoutIdempotency.service");
const { enqueueNotification, enqueueSaleNotification } = require("./notificationOutbox.service");
const {
    automaticProfitForEntry,
    automaticUnitCostForPlan,
} = require("../utils/profitCosts");
const { eventLinkSnapshot, isEventLinkPlan } = require("../utils/eventLinks");
const { isUniversalPlusProduct } = require("../utils/productDeliveryProfile");
const { assertUserCanPurchasePlatforms } = require("./userPlatformRestrictions.service");
const { isSportTvDs, provisionSportTvDs, finishSportTvDsProvisions } = require("./sportTvDsProvisioning.service");

function allocateComboPrices(comboPrice, comboItems) {
    const price = Number(comboPrice || 0);
    const regularTotal = comboItems.reduce((sum, item) => sum + Number(item.price || 0), 0);
    if (!comboItems.length) return [];

    if (regularTotal <= 0) {
        const equal = Number((price / comboItems.length).toFixed(2));
        return comboItems.map((item, index) => ({
            ...item,
            salePrice: index === comboItems.length - 1
                ? Number((price - equal * (comboItems.length - 1)).toFixed(2))
                : equal,
        }));
    }

    let allocated = 0;
    return comboItems.map((item, index) => {
        const salePrice = index === comboItems.length - 1
            ? Number((price - allocated).toFixed(2))
            : Number((price * (Number(item.price || 0) / regularTotal)).toFixed(2));
        allocated += salePrice;
        return { ...item, salePrice };
    });
}

function requiresInventoryAccount(plan) {
    return !isEventLinkPlan(plan)
        && String(plan?.type || "").trim().toLowerCase() !== "correo";
}

async function findLiveEventLink(conn, platformId) {
    const [rows] = await conn.query(
        `SELECT id, title, url, ends_at, unit_cost, currency
           FROM event_links
          WHERE platform_id = ?
            AND is_active = 1
            AND ends_at > UTC_TIMESTAMP()
          ORDER BY published_at DESC, id DESC
          LIMIT 1
          FOR UPDATE`,
        [platformId]
    );
    return eventLinkSnapshot(rows[0]);
}

async function loadIndividualPlans(conn, platformPriceIds, salesChannel = "reseller") {
    if (!platformPriceIds.length) return [];
    const liteCatalog = isLiteChannel(salesChannel);
    const liteFlag = liteCatalog ? 1 : 0;

    const placeholders = platformPriceIds.map(() => "?").join(",");
    const [planRows] = await conn.query(
        `SELECT
            pp.id AS platform_price_id,
            pp.platform_id,
            pp.duration_id,
            CASE WHEN ? = 1 THEN pp.lite_price_cop ELSE pp.price END AS price,
            CASE WHEN ? = 1 THEN 'COP' ELSE pp.currency END AS currency,
            d.days,
            p.name AS platform_name,
            p.slug AS platform_slug,
            p.type,
            p.is_event_link,
            p.event_link_unit_cost,
            p.show_device_rule,
            p.product_details
         FROM platform_prices pp
         JOIN durations d ON d.id = pp.duration_id
         JOIN platforms p ON p.id = pp.platform_id
         WHERE pp.id IN (${placeholders})
           AND p.is_active = 1
           AND (
             (? = 1 AND UPPER(pp.currency) = 'COP' AND COALESCE(pp.show_in_lite, 0) = 1 AND pp.lite_price_cop IS NOT NULL)
             OR
             (? = 0 AND pp.is_active = 1)
           )`,
        [liteFlag, liteFlag, ...platformPriceIds, liteFlag, liteFlag]
    );

    const byId = new Map(planRows.map((p) => [Number(p.platform_price_id), p]));
    const missing = platformPriceIds.filter((id) => !byId.has(Number(id)));
    if (missing.length) {
        const err = new Error("Uno o mas planes no existen o estan inactivos.");
        err.status = 404;
        err.payload = { missingPlatformPriceIds: missing };
        throw err;
    }

    return platformPriceIds.map((id) => byId.get(Number(id)));
}

async function loadComboEntries(conn, comboRequests, currency, salesChannel = "reseller") {
    if (!comboRequests.length) return [];
    const liteCatalog = isLiteChannel(salesChannel);
    const liteFlag = liteCatalog ? 1 : 0;

    const comboIds = [...new Set(comboRequests.map((combo) => combo.comboId))];
    const comboPlaceholders = comboIds.map(() => "?").join(",");

    const [comboRows] = await conn.query(
        `SELECT c.id, c.name,
                CASE WHEN ? = 1 THEN cp.lite_price_cop ELSE cp.price END AS price,
                CASE WHEN ? = 1 THEN 'COP' ELSE cp.currency END AS currency
         FROM combos c
         JOIN combo_prices cp ON cp.combo_id = c.id
         WHERE c.id IN (${comboPlaceholders})
           AND c.is_active = 1
           AND (
             (? = 1 AND UPPER(cp.currency) = 'COP' AND COALESCE(cp.show_in_lite, 0) = 1 AND cp.lite_price_cop IS NOT NULL)
             OR
             (? = 0 AND cp.is_active = 1 AND UPPER(cp.currency) = ?)
           )`,
        [liteFlag, liteFlag, ...comboIds, liteFlag, liteFlag, currency]
    );

    const comboMap = new Map(comboRows.map((combo) => [Number(combo.id), combo]));
    const missingCombos = comboIds.filter((id) => !comboMap.has(Number(id)));
    if (missingCombos.length) {
        const err = new Error("Uno o mas combos no existen, estan inactivos o no tienen precio en tu moneda.");
        err.status = 404;
        err.payload = { missingComboIds: missingCombos };
        throw err;
    }

    const [comboItemRows] = await conn.query(
        `SELECT
            ci.combo_id,
            ci.quantity,
            pp.id AS platform_price_id,
            pp.platform_id,
            pp.duration_id,
            CASE WHEN ? = 1 THEN COALESCE(pp.lite_price_cop, pp.price) ELSE pp.price END AS price,
            CASE WHEN ? = 1 THEN 'COP' ELSE pp.currency END AS currency,
            d.days,
            p.name AS platform_name,
            p.slug AS platform_slug,
            p.type,
            p.is_event_link,
            p.event_link_unit_cost,
            p.show_device_rule,
            p.product_details
         FROM combo_items ci
         JOIN platform_prices pp ON pp.platform_id = ci.platform_id
            AND pp.duration_id = ci.duration_id
            AND UPPER(pp.currency) = ?
            AND pp.is_active = 1
         JOIN durations d ON d.id = pp.duration_id
         JOIN platforms p ON p.id = pp.platform_id AND p.is_active = 1
         WHERE ci.combo_id IN (${comboPlaceholders})
         ORDER BY ci.combo_id ASC, ci.sort_order ASC, ci.id ASC`,
        [liteFlag, liteFlag, currency, ...comboIds]
    );

    const [expectedRows] = await conn.query(
        `SELECT combo_id, SUM(quantity) AS expected_count
         FROM combo_items
         WHERE combo_id IN (${comboPlaceholders})
         GROUP BY combo_id`,
        comboIds
    );
    const expectedCountByCombo = new Map(expectedRows.map((row) => [Number(row.combo_id), Number(row.expected_count || 0)]));

    const itemsByCombo = new Map();
    for (const row of comboItemRows) {
        if (!itemsByCombo.has(row.combo_id)) itemsByCombo.set(row.combo_id, []);
        for (let i = 0; i < Number(row.quantity || 1); i += 1) {
            itemsByCombo.get(row.combo_id).push({ ...row });
        }
    }

    for (const comboId of comboIds) {
        const resolvedCount = itemsByCombo.get(comboId)?.length || 0;
        const expectedCount = expectedCountByCombo.get(comboId) || 0;
        if (!resolvedCount || resolvedCount !== expectedCount) {
            const err = new Error(`El combo ${comboMap.get(comboId)?.name || comboId} tiene plataformas sin precio activo para ${currency}.`);
            err.status = 400;
            throw err;
        }
    }

    const entries = [];
    for (const request of comboRequests) {
        const combo = comboMap.get(request.comboId);
        const comboItems = itemsByCombo.get(request.comboId) || [];

        for (let n = 0; n < request.quantity; n += 1) {
            const allocated = allocateComboPrices(Number(combo.price || 0), comboItems);
            for (const item of allocated) {
                entries.push({
                    plan: item,
                    salePrice: item.salePrice,
                    comboId: combo.id,
                    comboName: combo.name,
                });
            }
        }
    }

    return entries;
}

async function checkoutService({ userId, items, combos, recordProfit, profitAmount, salesChannel = "reseller", idempotencyKey = null }) {
    const liteCheckout = isLiteChannel(salesChannel);
    const platformPriceIds = (Array.isArray(items) ? items : [])
        .map((x) => Number(x?.platformPriceId))
        .filter((n) => Number.isFinite(n) && n > 0);

    const comboRequests = (Array.isArray(combos) ? combos : [])
        .map((x) => ({
            comboId: Number(x?.comboId ?? x?.id),
            quantity: Math.max(1, Number(x?.quantity || 1)),
        }))
        .filter((x) => Number.isInteger(x.comboId) && x.comboId > 0);

    if (!platformPriceIds.length && !comboRequests.length) {
        const err = new Error("Debes enviar al menos un item o combo valido.");
        err.status = 400;
        throw err;
    }

    const requestedUnits = platformPriceIds.length + comboRequests.reduce((sum, combo) => sum + combo.quantity, 0);
    if (requestedUnits > 20) {
        const err = new Error("Maximo 20 items por checkout.");
        err.status = 400;
        throw err;
    }

    if (!liteCheckout && recordProfit && (!Number.isFinite(profitAmount) || profitAmount < 0)) {
        const err = new Error("profitAmount debe ser un numero >= 0.");
        err.status = 400;
        throw err;
    }

    const idempotencyPayload = {
        items: platformPriceIds,
        combos: comboRequests,
        recordProfit: Boolean(recordProfit),
        profitAmount: Number(profitAmount || 0),
        salesChannel,
    };
    const reservation = await reserveCheckoutIdempotency({
        userId,
        key: idempotencyKey,
        payload: idempotencyPayload,
    });
    if (reservation?.replay) return reservation.replay;

    const conn = await pool.getConnection();

    try {
        await conn.beginTransaction();

        const [userRows] = liteCheckout
            ? [[{ currency: "COP" }]]
            : await conn.query("SELECT currency FROM users WHERE id = ? LIMIT 1", [userId]);
        const userCurrency = normalizeCurrency(userRows?.[0]?.currency || "COP", "COP");
        const individualPlans = await loadIndividualPlans(conn, platformPriceIds, salesChannel);
        let currency = normalizeCurrency(individualPlans[0]?.currency || "", "");
        if (!currency) {
            currency = userCurrency;
        }
        if (!sameCurrency(currency, userCurrency)) {
            const err = new Error(`Tu cuenta opera en ${userCurrency}; solo puedes comprar productos en esa moneda.`);
            err.status = 400;
            throw err;
        }

        const purchaseEntries = individualPlans.map((plan) => ({
            plan,
            salePrice: Number(plan.price || 0),
            comboId: null,
            comboName: null,
        }));

        purchaseEntries.push(...await loadComboEntries(conn, comboRequests, currency, salesChannel));

        await assertUserCanPurchasePlatforms(
            conn,
            userId,
            purchaseEntries.map((entry) => entry.plan.platform_id)
        );

        const mixedCurrency = purchaseEntries.some((entry) => !sameCurrency(entry.plan.currency || "COP", currency));
        if (mixedCurrency) {
            const err = new Error("Todos los items deben tener la misma moneda.");
            err.status = 400;
            throw err;
        }

        const [walletRows] = await conn.query(
            "SELECT id, balance, currency FROM wallets WHERE user_id = ? FOR UPDATE",
            [userId]
        );

        let wallet;
        if (!walletRows.length) {
            const [wIns] = await conn.query(
                "INSERT INTO wallets (user_id, balance, currency) VALUES (?, 0.00, ?)",
                [userId, userCurrency]
            );
            wallet = { id: wIns.insertId, balance: 0.0, currency: userCurrency };
        } else {
            wallet = {
                ...walletRows[0],
                currency: normalizeCurrency(walletRows[0].currency || currency, currency),
            };
        }

        if (!sameCurrency(wallet.currency, currency)) {
            const err = new Error(`Tu wallet esta en ${wallet.currency}, pero el carrito esta en ${currency}.`);
            err.status = 400;
            throw err;
        }

        const total = Number(purchaseEntries.reduce((sum, entry) => sum + Number(entry.salePrice || 0), 0).toFixed(2));
        const balance = Number(wallet.balance);

        if (balance < total) {
            const err = new Error("Saldo insuficiente. Debes recargar, contacta con el administrador.");
            err.status = 402;
            err.payload = { needed: total, balance };
            throw err;
        }

        const orderCode = makeOrderCode();
        const [ordIns] = await conn.query(
            `INSERT INTO orders (user_id, order_code, total, currency, created_at)
             VALUES (?, ?, ?, ?, UTC_TIMESTAMP())`,
            [userId, orderCode, total, currency]
        );
        const orderId = ordIns.insertId;
        const results = [];
        const sportProvisionReferences = [];
        let automaticProfitToAdd = 0;

        for (const [entryIndex, entry] of purchaseEntries.entries()) {
            const plan = entry.plan;
            const sportTvDs = isSportTvDs(plan.platform_slug);
            const sportReference = sportTvDs ? `checkout:${reservation?.id}:${entryIndex}` : null;
            if (sportTvDs && !reservation?.id) {
                const err = new Error("Esta compra requiere una clave de idempotencia. Actualiza el carrito.");
                err.status = 400;
                throw err;
            }
            const eventLink = isEventLinkPlan(plan)
                ? await findLiveEventLink(conn, plan.platform_id)
                : null;
            if (isEventLinkPlan(plan) && !eventLink) {
                const err = new Error(`El enlace de ${plan.platform_name} ya no esta disponible. Actualiza el catalogo.`);
                err.status = 409;
                throw err;
            }
            const universalPlus = isUniversalPlusProduct({ platformName: plan.platform_name, platformSlug: plan.platform_slug });
            const needsAccount = requiresInventoryAccount(plan);
            const resolvedAccount = sportTvDs
                ? { account: await provisionSportTvDs(conn, {
                    reference: sportReference,
                    platformId: plan.platform_id, platformName: plan.platform_name, days: Number(plan.days),
                }), deliveredPlatformId: plan.platform_id }
                : needsAccount
                ? await findAvailableAccountForPlatform(conn, plan.platform_id, {
                    prioritizeSale: true,
                    requireProviderExpiry: universalPlus,
                })
                : null;
            if (sportTvDs) sportProvisionReferences.push(sportReference);

            if (needsAccount && !resolvedAccount?.account) {
                const err = new Error(universalPlus
                    ? "No hay cuentas de Universal+ con vigencia individual registrada en el inventario. Verifica la fecha recibida del proveedor y actualiza la cuenta."
                    : `No hay cuentas disponibles para ${plan.platform_name}. Contacta al administrador.`);
                err.status = 409;
                throw err;
            }
            const account = resolvedAccount?.account || null;
            const deliveredPlatformId = resolvedAccount?.deliveredPlatformId || (needsAccount ? null : plan.platform_id);

            // subscriptions.expires_at is the contractual calendar date in Colombia.
            // The account keeps a technical timestamp only for stock availability.
            const defaultExpiresAt = eventLink?.expiresAt || addDaysBogotaDateOnly(Number(plan.days));
            let expiresAt = defaultExpiresAt;
            if (sportTvDs) expiresAt = formatDateOnlyBogota(account.expires_at);
            if (universalPlus) {
                const supplierExpiry = formatDateOnlyBogota(account?.expires_at);
                if (supplierExpiry === "-") {
                    const err = new Error("La cuenta Universal+ no tiene registrada la vigencia del proveedor. Actualiza el inventario antes de intentar comprar.");
                    err.status = 409;
                    throw err;
                }
                expiresAt = supplierExpiry;
            }
            const expiresAtSql = toSqlDateTime(bogotaDateOnlyToUtcEndOfDay(expiresAt));
            const itemPrice = Number(entry.salePrice || 0);

            const [subIns] = await conn.query(
                `INSERT INTO subscriptions
                    (user_id, platform_id, platform_price_id, duration_id, platform_account_id,
                     event_link_id, event_link_url, event_link_title, event_link_ends_at,
                     delivered_platform_id, status, expires_at, price, currency)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
                [
                    userId,
                    plan.platform_id,
                    plan.platform_price_id,
                    plan.duration_id,
                    account?.id || null,
                    eventLink?.id || null,
                    eventLink?.url || null,
                    eventLink?.title || null,
                    eventLink?.endsAtSql || null,
                    deliveredPlatformId,
                    expiresAt,
                    itemPrice,
                    currency,
                ]
            );

            const subscriptionId = subIns.insertId;

            if (account?.id) {
                await conn.query(
                    `UPDATE platform_accounts
                     SET status='assigned', assigned_to_user_id=?, assigned_at=NOW(), expires_at=?
                     WHERE id=?`,
                    [userId, sportTvDs ? account.expires_at : expiresAtSql, account.id]
                );
            }

            const token = universalPlus ? null : await insertCredentialLinkWithRetry(conn, {
                subscriptionId,
                createdByUserId: userId,
            });

            const inventoryUnitCost = Number(account?.unit_cost || 0);
            const unitCostCurrency = normalizeCurrency(eventLink?.currency || account?.unit_cost_currency || "COP", "COP");
            const unitCost = eventLink
                ? Number(eventLink.unitCost || 0)
                : (inventoryUnitCost > 0 ? inventoryUnitCost : automaticUnitCostForPlan(plan));
            const comparableCost = unitCost <= 0 || sameCurrency(unitCostCurrency, currency);
            const itemProfit = comparableCost ? Number((itemPrice - unitCost).toFixed(2)) : null;
            if (comparableCost) {
                automaticProfitToAdd = Number((automaticProfitToAdd + automaticProfitForEntry({
                    plan,
                    salePrice: itemPrice,
                    unitCost,
                })).toFixed(2));
            }
            await conn.query(
                `INSERT INTO order_items
                    (order_id, subscription_id, platform_id, platform_price_id, price, cost_amount, cost_currency, profit_amount, combo_id, combo_name, delivered_platform_id, product_details_snapshot)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [orderId, subscriptionId, plan.platform_id, plan.platform_price_id, itemPrice, unitCost, unitCost > 0 ? unitCostCurrency : currency, itemProfit, entry.comboId, entry.comboName, deliveredPlatformId, plan.product_details || null]
            );

            results.push({
                subscriptionId,
                plan,
                account,
                eventLink,
                expiresAt,
                token,
                purchasedPlatformId: plan.platform_id,
                purchasedPlatformName: plan.platform_name,
                purchasedPlatformSlug: plan.platform_slug,
                deliveredPlatformId,
                deliveredPlatformName: account?.delivered_platform_name || plan.platform_name,
                usedFallback: Boolean(resolvedAccount?.usedFallback),
            });
        }

        const newBalance = balance - total;
        // Preserve the optional manual-profit workflow, but keep it bounded by
        // the server-calculated purchase total.
        const manualProfitToAdd = !liteCheckout && recordProfit
            ? Math.min(Number(profitAmount || 0), total)
            : 0;
        const profitToAdd = Number((automaticProfitToAdd + manualProfitToAdd).toFixed(2));

        await conn.query(
            "UPDATE wallets SET balance = ?, profit_total = profit_total + ? WHERE id = ?",
            [newBalance, profitToAdd, wallet.id]
        );

        await conn.query(
            `INSERT INTO wallet_transactions
                (wallet_id, type, amount, balance_after, reference_type, reference_id, note)
             VALUES (?, 'purchase', ?, ?, 'order', ?, ?)`,
            [wallet.id, -Number(total), newBalance, orderId, `Orden ${orderCode}`]
        );

        if (automaticProfitToAdd > 0) {
            await conn.query(
                `INSERT INTO wallet_transactions
                    (wallet_id, type, amount, balance_after, reference_type, reference_id, note)
                 VALUES (?, 'profit', ?, ?, 'order', ?, ?)`,
                [wallet.id, automaticProfitToAdd, newBalance, orderId, `Ganancia automática producto sin costo: ${orderCode}`]
            );
        }

        if (manualProfitToAdd > 0) {
            await conn.query(
                `INSERT INTO wallet_transactions
                    (wallet_id, type, amount, balance_after, reference_type, reference_id, note)
                 VALUES (?, 'profit', ?, ?, 'order', ?, ?)`,
                [wallet.id, manualProfitToAdd, newBalance, orderId, `Ganancia registrada en orden ${orderCode}`]
            );
        }

        await completeCheckoutIdempotency(conn, reservation, {
            orderId,
            orderCode,
            count: results.length,
            total,
            currency,
        });

        const [[buyerInfo]] = await conn.query(
            "SELECT name, email FROM users WHERE id = ? LIMIT 1",
            [userId]
        );
        if (buyerInfo?.email) {
            await enqueueNotification(conn, {
                channel: "email",
                eventType: "order_delivery",
                dedupeKey: `order-delivery:${orderId}`,
                payload: { orderId },
            });
        }
        await enqueueSaleNotification(conn, {
            orderId,
            seller: buyerInfo?.name || buyerInfo?.email || `ID ${userId}`,
            platforms: purchaseEntries.map((entry) => entry.comboName ? `${entry.comboName}: ${entry.plan.platform_name}` : entry.plan.platform_name),
            total,
            currency,
            discount: total,
            profit: profitToAdd,
            newBalance,
            orderCode,
        });

        await conn.commit();
        if (sportProvisionReferences.length) {
            await finishSportTvDsProvisions(sportProvisionReferences).catch(() => {
                console.error("[sport-tv-ds] No se pudo limpiar el registro cifrado del pedido.");
            });
        }
        schedulePlatformStockAlertCheck();

        const [wAfter] = await pool.query(
            "SELECT balance, profit_total, currency FROM wallets WHERE id = ? LIMIT 1",
            [wallet.id]
        );
        const deliveryMessage = buildDeliveryMessage({
            orderCode,
            results,
            baseUrl: process.env.PUBLIC_BASE_URL || "http://localhost:3000",
        });

        return {
            ok: true,
            orderId,
            orderCode,
            count: results.length,
            subscriptionIds: results.map((r) => r.subscriptionId),
            deliveryMessage,
            total,
            currency,
            wallet: {
                balance: Number(wAfter?.[0]?.balance ?? newBalance),
                profit_total: Number(wAfter?.[0]?.profit_total ?? 0),
                currency: wAfter?.[0]?.currency ?? currency,
            },
        };
    } catch (err) {
        try { await conn.rollback(); } catch { }
        await failCheckoutIdempotency(reservation);
        throw err;
    } finally {
        conn.release();
    }
}

module.exports = {
    checkoutService,
    __testing: {
        automaticProfitForEntry,
        automaticUnitCostForPlan,
    },
};
