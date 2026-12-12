const express = require("express");
const pool = require("../db");
const requireAuth = require("../middleware/requireAuth");
const requireRole = require("../middleware/requireRole");
const { renewSubscription } = require("../services/renewal.service");
const {
    beginAdminOperation,
    completeAdminOperation,
    isDuplicateKeyError,
    replayAdminOperation,
    requestFingerprint,
    validIdempotencyKey,
} = require("../services/adminOperationIdempotency.service");
const { reverseSubscriptionRenewal } = require("../services/renewalReversal.service");
const { enqueueNotification } = require("../services/notificationOutbox.service");
const {
    excludeInactiveMasterAccountSql,
    excludeManuallyHiddenExpirationSql,
} = require("../services/expirationVisibility.service");
const {
    buildExpirationCtes,
    buildExpirationDatePredicates,
    buildLaterSubscriptionExclusionSql,
    buildPendingExpirationCountQuery,
} = require("../services/expirationQuery.service");
const {
    attendExpiration,
    reactivateDisabledExpiration,
    DISABLE_REASON,
    LEGACY_RELEASE_REASON,
} = require("../services/expirationAttendance.service");
const DISABLE_REASONS_SQL = [DISABLE_REASON, LEGACY_RELEASE_REASON].map((reason) => `'${reason.replace(/'/g, "''")}'`).join(", ");

const router = express.Router();

// ✅ Historial de compras (subscriptions) con PAGINACIÓN + FILTROS
router.get("/admin/orders", requireAuth, requireRole("admin"), async (req, res) => {
    try {
        const {
            userId,
            status,
            platformId,
            platformName,
            currency,
            q,
            dateFrom,
            dateTo,
        } = req.query;

        // pagination
        const page = Math.max(parseInt(req.query.page || "1", 10), 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit || "50", 10), 1), 200);
        const offset = (page - 1) * limit;

        const where = [];
        const params = [];

        if (userId) {
            where.push("s.user_id = ?");
            params.push(Number(userId));
        }
        if (status) {
            where.push("s.status = ?");
            params.push(String(status));
        }
        if (platformId) {
            where.push("s.platform_id = ?");
            params.push(Number(platformId));
        }
        if (platformName) {
            where.push("p.name LIKE ?");
            params.push(`%${String(platformName).trim()}%`);
        }
        if (currency) {
            where.push("o.currency = ?");
            params.push(String(currency));
        }

        // búsqueda general: usuario, plataforma, ID de pedido, correo de cuenta vendida
        if (q) {
            const qTrim = String(q).trim();
            const qq = `%${qTrim}%`;
            // Si parece un número busca también por ID exacto de pedido
            const isNumeric = /^\d+$/.test(qTrim);
            if (isNumeric) {
                where.push("(s.id = ? OR o.id = ? OR o.order_code LIKE ? OR u.email LIKE ? OR u.name LIKE ? OR p.name LIKE ? OR pa.email LIKE ?)");
                params.push(Number(qTrim), Number(qTrim), qq, qq, qq, qq, qq);
            } else {
                where.push("(o.order_code LIKE ? OR u.email LIKE ? OR u.name LIKE ? OR p.name LIKE ? OR pa.email LIKE ? OR CAST(s.id AS CHAR) LIKE ?)");
                params.push(qq, qq, qq, qq, qq, qq);
            }
        }

        // rango de fechas (por created_at)
        if (dateFrom) {
            where.push("DATE(o.created_at) >= DATE(?)");
            params.push(String(dateFrom));
        }
        if (dateTo) {
            where.push("DATE(o.created_at) <= DATE(?)");
            params.push(String(dateTo));
        }

        const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

        // total
        const [countRows] = await pool.query(
            `
      SELECT COUNT(*) AS total
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      JOIN subscriptions s ON s.id = oi.subscription_id
      JOIN users u ON u.id = s.user_id
      JOIN platforms p ON p.id = s.platform_id
      JOIN durations d ON d.id = s.duration_id
      LEFT JOIN platform_accounts pa ON pa.id = s.platform_account_id
      ${whereSql}
      `,
            params
        );

        const total = Number(countRows?.[0]?.total || 0);
        const pages = Math.max(Math.ceil(total / limit), 1);

        // items (MariaDB: LIMIT offset, limit => LIMIT ?, ?)
        const [rows] = await pool.query(
            `
      SELECT
        s.id AS orderId,
        oi.id AS itemId,
        o.id AS purchaseOrderId,
        o.order_code AS orderCode,
        s.status,
        oi.price,
        o.currency,
        s.expires_at,
        o.created_at,
        u.id AS userId,
        u.email AS userEmail,
        u.name AS userName,
        p.id AS platformId,
        p.name AS platformName,
        p.slug AS platformSlug,
        d.id AS durationId,
        d.name AS durationName,
        d.days,
        pa.id AS accountId,
        pa.email AS accountEmail,
        pa.profile_number AS accountProfile,
        pa.pin AS accountPin
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      JOIN subscriptions s ON s.id = oi.subscription_id
      JOIN users u ON u.id = s.user_id
      JOIN platforms p ON p.id = s.platform_id
      JOIN durations d ON d.id = s.duration_id
      LEFT JOIN platform_accounts pa ON pa.id = s.platform_account_id
      ${whereSql}
      ORDER BY o.created_at DESC, oi.id DESC
      LIMIT ?, ?
      `,
            [...params, offset, limit]
        );

        return res.json({
            page,
            limit,
            total,
            pages,
            items: rows,
        });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ message: "Error interno." });
    }
});

// ✅ Detalle de una compra (igual que antes)
router.get("/admin/orders/:id", requireAuth, requireRole("admin"), async (req, res) => {
    try {
        const { id } = req.params;

        const [rows] = await pool.query(
            `SELECT
        s.*,
        u.email AS user_email,
        u.name AS user_name,
        p.name AS platform_name,
        d.name AS duration_name,
        d.days,
        pp.is_renewable,
        pa.email AS account_email,
        pa.password AS account_password,
        pa.pin AS account_pin,
        pa.profile_number AS account_profile,
        pa.expires_at AS account_expires_at,
        s.expires_at AS effective_expires_at,
        DATE_FORMAT(DATE(s.expires_at), '%Y-%m-%d') AS expires_date
      FROM subscriptions s
      JOIN users u ON u.id = s.user_id
      JOIN platforms p ON p.id = s.platform_id
      JOIN durations d ON d.id = s.duration_id
      LEFT JOIN platform_prices pp ON pp.id = s.platform_price_id
      LEFT JOIN platform_accounts pa ON pa.id = s.platform_account_id
      WHERE s.id = ?
      LIMIT 1`,
            [id]
        );

        if (!rows.length) return res.status(404).json({ message: "Orden no encontrada." });
        return res.json(rows[0]);
    } catch (err) {
        console.error(err);
        return res.status(500).json({ message: "Error interno." });
    }
});

/**
 * POST /admin/orders/:id/renew
 * Body: { newAccountId?, deductWallet, overridePrice?, note? }
 */
router.post("/admin/orders/:id/renew", requireAuth, requireRole("admin"), async (req, res) => {
    const orderId = Number(req.params.id);
    const { newAccountId, deductWallet, overridePrice, note, extendedRenewal } = req.body || {};

    if (!Number.isFinite(orderId) || orderId <= 0) {
        return res.status(400).json({ message: "ID de pedido inválido." });
    }

    const rawKey = req.get("Idempotency-Key");
    if (rawKey && !validIdempotencyKey(rawKey)) {
        return res.status(400).json({ message: "La clave idempotente no tiene un formato válido." });
    }
    const operation = rawKey ? {
        actorUserId: req.user.id,
        key: rawKey,
        type: "renewal",
        requestHash: requestFingerprint({ method: "POST", path: `/admin/orders/${orderId}/renew`, body: req.body || {} }),
    } : null;

    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        if (operation) await beginAdminOperation(conn, operation);
        const result = await renewSubscription({
            conn,
            subscriptionId: orderId,
            actorUserId: req.user.id,
            actorRole: "admin",
            deductWallet: deductWallet !== false,
            overridePrice,
            note,
            newAccountId,
            allowAccountChange: true,
            extendedRenewal: extendedRenewal === true,
        });

        const [userRows] = await conn.query(
            "SELECT name, email FROM users WHERE id = ? LIMIT 1",
            [result.userId]
        );
        const buyer = userRows?.[0] || null;
        await enqueueNotification(conn, {
            channel: "telegram",
            eventType: "renewal_sale",
            dedupeKey: `telegram-renewal:${result.renewalOrderId}`,
            payload: {
                seller: buyer?.name || buyer?.email || `ID ${result.userId}`,
                platform: result.platformName,
                total: result.amountCharged,
                currency: result.currency,
                newBalance: result.newBalance,
                orderCode: result.renewalOrderCode,
                subscriptionId: result.subscriptionId,
                renewalOrderId: result.renewalOrderId,
                previousOrderCode: result.previousOrderCode,
                actor: req.user.email || req.user.name || "admin",
            },
        });

        if (operation) {
            await completeAdminOperation(conn, operation, result, {
                orderId: result.renewalOrderId,
                subscriptionId: result.subscriptionId,
            });
        }

        await conn.commit();

        return res.json(result);
    } catch (err) {
        await conn.rollback();
        if (operation && isDuplicateKeyError(err)) {
            const replay = await replayAdminOperation(pool, operation).catch(() => ({ found: false }));
            if (replay.conflict) return res.status(409).json({ code: "idempotency_conflict", message: "La clave ya se usó con otra solicitud." });
            if (replay.expired) return res.status(410).json({ code: "idempotency_result_expired", message: "La renovación ya fue procesada; el resultado expiró y no se volverá a cobrar." });
            if (replay.result) return res.status(200).json(replay.result);
        }
        console.error("Error POST /admin/orders/:id/renew:", err);
        return res.status(err?.status || 500).json({ message: err?.message || "Error interno al renovar." });
    } finally {
        conn.release();
    }
});

router.get("/admin/renewals/logs", requireAuth, requireRole("admin"), async (req, res) => {
    try {
        const page = Math.max(parseInt(req.query.page || "1", 10), 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit || "20", 10), 1), 100);
        const offset = (page - 1) * limit;
        const q = String(req.query.q || "").trim();
        const actorRole = String(req.query.actorRole || "").trim();

        const where = [];
        const params = [];

        if (q) {
            const qq = `%${q}%`;
            where.push(`(
                CAST(srl.subscription_id AS CHAR) LIKE ? OR
                srl.renewal_order_code LIKE ? OR
                srl.previous_order_code LIKE ? OR
                u.email LIKE ? OR
                p.name LIKE ? OR
                actor.email LIKE ?
            )`);
            params.push(qq, qq, qq, qq, qq, qq);
        }

        if (actorRole) {
            where.push("srl.actor_role = ?");
            params.push(actorRole);
        }

        const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

        const [[countRow]] = await pool.query(
            `SELECT COUNT(*) AS total
             FROM subscription_renewal_logs srl
             JOIN users u ON u.id = srl.user_id
             LEFT JOIN users actor ON actor.id = srl.actor_user_id
             LEFT JOIN platforms p ON p.id = srl.platform_id
             ${whereSql}`,
            params
        );

        const [rows] = await pool.query(
            `SELECT
                srl.*,
                CASE
                    WHEN srl.state_before_json IS NOT NULL AND srl.state_after_json IS NOT NULL THEN 1
                    WHEN srl.previous_account_id IS NOT NULL
                     AND srl.previous_account_id = srl.new_account_id
                     AND srl.previous_expires_at IS NOT NULL
                     AND srl.new_expires_at IS NOT NULL
                     AND NOT EXISTS (
                         SELECT 1 FROM subscription_renewal_logs active_later
                         WHERE active_later.subscription_id = srl.subscription_id
                           AND active_later.id > srl.id
                           AND active_later.reversed_at IS NULL
                     )
                     AND EXISTS (
                         SELECT 1 FROM subscription_renewal_logs successor
                         WHERE successor.id = (
                             SELECT MIN(candidate.id)
                             FROM subscription_renewal_logs candidate
                             WHERE candidate.subscription_id = srl.subscription_id
                               AND candidate.id > srl.id
                         )
                           AND successor.reversed_at IS NOT NULL
                           AND successor.state_before_json IS NOT NULL
                           AND successor.previous_account_id = srl.new_account_id
                           AND successor.new_account_id = srl.new_account_id
                     ) THEN 1
                    ELSE 0
                END AS has_reversible_history,
                u.email AS user_email,
                u.name AS user_name,
                actor.email AS actor_email,
                reversed_actor.email AS reversed_by_email,
                p.name AS platform_name
             FROM subscription_renewal_logs srl
             JOIN users u ON u.id = srl.user_id
             LEFT JOIN users actor ON actor.id = srl.actor_user_id
             LEFT JOIN users reversed_actor ON reversed_actor.id = srl.reversed_by_user_id
             LEFT JOIN platforms p ON p.id = srl.platform_id
             ${whereSql}
             ORDER BY srl.created_at DESC, srl.id DESC
             LIMIT ? OFFSET ?`,
            [...params, limit, offset]
        );

        return res.json({
            ok: true,
            items: rows,
            total: Number(countRow?.total || 0),
            page,
            limit,
            totalPages: Math.max(Math.ceil(Number(countRow?.total || 0) / limit), 1),
        });
    } catch (err) {
        console.error("Error GET /admin/renewals/logs:", err);
        return res.status(500).json({ message: "Error cargando logs de renovaciones." });
    }
});

router.post("/admin/renewals/:id/reverse", requireAuth, requireRole("admin"), async (req, res) => {
    const renewalLogId = Number(req.params.id);
    if (!Number.isInteger(renewalLogId) || renewalLogId <= 0) {
        return res.status(400).json({ message: "ID de renovación inválido." });
    }

    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const result = await reverseSubscriptionRenewal({
            conn,
            renewalLogId,
            actorUserId: req.user.id,
        });
        await conn.commit();
        return res.json({ ok: true, ...result });
    } catch (error) {
        await conn.rollback();
        console.error("Error POST /admin/renewals/:id/reverse:", error);
        return res.status(error?.status || 500).json({ message: error?.message || "No se pudo devolver la renovación." });
    } finally {
        conn.release();
    }
});

// ✅ Vencimientos (Admin) - Todas las cuentas próximas a vencer o vencidas
router.get("/admin/orders-expiring", requireAuth, requireRole("admin"), async (req, res) => {
    try {
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.max(1, Number(req.query.limit) || 20);
        const offset = (page - 1) * limit;

        const { q, platform, email, accountEmail } = req.query;
        const todayBogotaSql = "DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '-05:00'))";

        // Por defecto: <= 7 días (para el admin es mejor un margen un poco mayor, o igual 3)
        // Usaremos <= 7 días 
        let whereCols = [
            "s.status != 'cancelled'",
            buildLaterSubscriptionExclusionSql(),
            excludeInactiveMasterAccountSql(),
        ];
        let params = [];

        if (q) {
            const qRaw = String(q).trim();
            const qNum = Number(qRaw) || 0;
            const isNumericOnly = /^\d+$/.test(qRaw);

            if (isNumericOnly) {
                whereCols.push("s.id = ?");
                params.push(qNum);
            } else {
                whereCols.push(`EXISTS (
                    SELECT 1
                    FROM order_items oi_q
                    JOIN orders o_q ON o_q.id = oi_q.order_id
                    WHERE oi_q.subscription_id = s.id
                      AND o_q.order_code LIKE ?
                )`);
                params.push(`%${qRaw}%`);
            }
        }

        whereCols.push(...buildExpirationDatePredicates({
            expiryFilter: req.query.expiryFilter,
            includeUpcomingWindow: !q,
        }));

        if (platform) {
            whereCols.push("p.slug = ?");
            params.push(platform);
        }

        if (email) {
            whereCols.push("u.email LIKE ?");
            params.push(`%${email}%`);
        }

        if (accountEmail) {
            whereCols.push("acc.email LIKE ?");
            params.push(`%${accountEmail}%`);
        }

        // Optional: filter by attended status
        const attended = req.query.attended;
        if (attended !== undefined && attended !== "all") {
            whereCols.push("COALESCE(s.is_attended, 0) = ?");
            params.push(Number(attended) === 1 ? 1 : 0);
        } else if (attended === undefined || attended === "0") {
            whereCols.push("COALESCE(s.is_attended, 0) = 0");
        }

        // A manual dismissal must remain hidden when the date reaches the
        // expiration window. It is cleared only by an explicit renewal or
        // replacement, which starts a new lifecycle for this subscription.
        if (attended !== "1" && attended !== "all") {
            whereCols.push(excludeManuallyHiddenExpirationSql());
        }

        const whereSql = "WHERE " + whereCols.join(" AND ");

        const [rows] = await pool.query(
            `${buildExpirationCtes({ includeAccountFirstExpiration: true })}
             SELECT
               COUNT(*) OVER() AS total,
               s.id,
               current_order.order_id,
               current_order.order_code,
               s.platform_id,
               s.platform_account_id,
               s.expires_at AS subscription_expires_at,
               acc.expires_at AS account_expires_at,
               s.expires_at AS expires_at,
               s.expires_at AS effective_expires_at,
               DATE_FORMAT(s.expires_at, '%Y-%m-%d') AS expires_date,
               DATEDIFF(DATE(s.expires_at), ${todayBogotaSql}) AS days_remaining,
               s.status,
               s.price,
               s.currency,
               s.is_attended,
               EXISTS (
                   SELECT 1 FROM account_release_logs disabled
                    WHERE disabled.subscription_id = s.id
                      AND disabled.reason IN (${DISABLE_REASONS_SQL})
               ) AS profile_disabled,
               u.email AS user_email,
               p.name AS platform_name,
               p.slug AS platform_slug,
               acc.email AS account_email,
               acc.password AS account_password,
               acc.profile_number
             FROM subscriptions s
             JOIN platforms p ON p.id = s.platform_id
             JOIN users u ON u.id = s.user_id
             LEFT JOIN platform_accounts acc ON acc.id = s.platform_account_id
             LEFT JOIN latest_subscription_orders current_order ON current_order.subscription_id = s.id
             LEFT JOIN account_first_expiration acc_first_expiration ON acc_first_expiration.platform_account_id = s.platform_account_id
             ${whereSql}
             ORDER BY
                acc_first_expiration.first_expiration_date ASC,
               COALESCE(acc.email, '') ASC,
                DATE(s.expires_at) ASC,
                s.expires_at ASC,
                s.id ASC
             LIMIT ?, ?`,
            [...params, offset, limit]
        );

        let total = Number(rows[0]?.total || 0);
        if (rows.length === 0 && offset > 0) {
            const [countRows] = await pool.query(
                `${buildExpirationCtes()}
                 SELECT COUNT(*) AS total
                 FROM subscriptions s
                 JOIN platforms p ON p.id = s.platform_id
                 JOIN users u ON u.id = s.user_id
                 LEFT JOIN platform_accounts acc ON acc.id = s.platform_account_id
                 LEFT JOIN latest_subscription_orders current_order ON current_order.subscription_id = s.id
                 ${whereSql}`,
                params
            );
            total = Number(countRows[0]?.total || 0);
        }

        const items = rows
            .filter((row) => row.id !== null)
            .map(({ total: _total, ...item }) => item);
        const pages = Math.ceil(total / limit);

        return res.json({
            page,
            limit,
            total,
            pages,
            items,
        });

    } catch (err) {
        console.error("Error en GET /admin/orders-expiring:", err);
        return res.status(500).json({ message: "Error cargando vencimientos." });
    }
});

// Mark the expiration attended and release its linked inventory profile atomically.
router.post("/admin/orders/:id/attend", requireAuth, requireRole("admin"), async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const subscriptionId = Number(req.params.id);
        const requested = req.body?.is_attended;

        if (!Number.isInteger(subscriptionId) || subscriptionId <= 0) {
            return res.status(400).json({ message: "ID de vencimiento inválido." });
        }
        if (![true, false, 0, 1, "0", "1"].includes(requested)) {
            return res.status(400).json({ message: "Indica si el vencimiento queda atendido." });
        }

        await conn.beginTransaction();
        const result = await attendExpiration(conn, {
            subscriptionId,
            adminUserId: req.user?.id || null,
            isAttended: requested === true || requested === 1 || requested === "1",
        });
        await conn.commit();
        return res.json({ ok: true, ...result });
    } catch (err) {
        await conn.rollback();
        if (!err.status || err.status >= 500) console.error("Error en POST /admin/orders/:id/attend:", err);
        return res.status(err.status || 500).json({ message: err.message || "Error actualizando estado." });
    } finally {
        conn.release();
    }
});

router.post("/admin/orders/:id/reactivate", requireAuth, requireRole("admin"), async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const subscriptionId = Number(req.params.id);
        if (!Number.isInteger(subscriptionId) || subscriptionId <= 0) {
            return res.status(400).json({ message: "ID de vencimiento inválido." });
        }

        await conn.beginTransaction();
        const result = await reactivateDisabledExpiration(conn, {
            subscriptionId,
            adminUserId: req.user?.id || null,
            publicBaseUrl: process.env.PUBLIC_BASE_URL,
        });
        await conn.commit();
        return res.json({ ok: true, ...result });
    } catch (err) {
        await conn.rollback();
        if (!err.status || err.status >= 500) console.error("Error en POST /admin/orders/:id/reactivate:", err);
        return res.status(err.status || 500).json({ message: err.message || "Error restaurando el perfil." });
    } finally {
        conn.release();
    }
});

// ✅ Bulk attend expirations (Admin)
router.post("/admin/orders/attend-bulk", requireAuth, requireRole("admin"), async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
        const uniqueIds = Array.from(new Set(
            rawIds
                .map((value) => Number(value))
                .filter((value) => Number.isInteger(value) && value > 0)
        ));

        if (!uniqueIds.length) {
            return res.status(400).json({ message: "El archivo no contiene IDs de vencimientos validos." });
        }

        if (uniqueIds.length > 2000) {
            return res.status(400).json({ message: "Maximo 2000 vencimientos por carga." });
        }

        const placeholders = uniqueIds.map(() => "?").join(",");
        await conn.beginTransaction();
        const [existingRows] = await conn.query(
            `SELECT id FROM subscriptions WHERE id IN (${placeholders}) ORDER BY id FOR UPDATE`,
            uniqueIds
        );

        const foundIds = new Set(existingRows.map((row) => Number(row.id)));
        const notFoundIds = uniqueIds.filter((id) => !foundIds.has(id));
        let updated = 0;
        let alreadyAttended = 0;
        const disabledIds = [];
        const processedIds = [];
        const blockedIds = [];
        for (const row of existingRows) {
            await conn.query("SAVEPOINT attend_expiration_row");
            try {
                const result = await attendExpiration(conn, {
                    subscriptionId: Number(row.id),
                    adminUserId: req.user?.id || null,
                    isAttended: true,
                });
                await conn.query("RELEASE SAVEPOINT attend_expiration_row");
                processedIds.push(Number(row.id));
                if (result.alreadyAttended) alreadyAttended += 1;
                else updated += 1;
                if (result.profileDisabled) disabledIds.push(Number(row.id));
            } catch (rowError) {
                await conn.query("ROLLBACK TO SAVEPOINT attend_expiration_row");
                await conn.query("RELEASE SAVEPOINT attend_expiration_row");
                if (rowError.code !== "PROFILE_IN_USE") throw rowError;
                blockedIds.push(Number(row.id));
            }
        }

        await conn.commit();

        return res.json({
            ok: true,
            requested: rawIds.length,
            unique: uniqueIds.length,
            found: existingRows.length,
            updated,
            alreadyAttended,
            processedIds,
            disabledProfiles: disabledIds.length,
            disabledIds,
            blocked: blockedIds.length,
            blockedIds,
            notFound: notFoundIds.length,
            notFoundIds: notFoundIds.slice(0, 25),
        });
    } catch (err) {
        await conn.rollback();
        if (!err.status || err.status >= 500) console.error("Error en POST /admin/orders/attend-bulk:", err);
        return res.status(err.status || 500).json({ message: err.message || "Error actualizando vencimientos masivos." });
    } finally {
        conn.release();
    }
});

// ✅ Count pending expirations (Admin)
router.get("/admin/orders-expiring-count", requireAuth, requireRole("admin"), async (req, res) => {
    try {
        const [rows] = await pool.query(buildPendingExpirationCountQuery());
        return res.json({ count: rows[0].count });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ message: "Error contando vencimientos." });
    }
});

module.exports = router;
