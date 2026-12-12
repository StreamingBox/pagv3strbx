const express = require("express");
const requireAuth = require("../middleware/requireAuth");
const requireRole = require("../middleware/requireRole");

const {
    getInventory,
    getSellableInventory,
    getInventoryAccountDetail,
    exportInventoryCsv,
    patchInventory,
} = require("../services/inventory.service");

const { sellAccountFromInventory, sellAccountsFromInventory } = require("../services/sellAccount.service");
const pool = require("../db");
const {
    isDuplicateKeyError,
    purgeExpiredAdminOperationResults,
    replayAdminOperation,
    requestFingerprint,
    validIdempotencyKey,
} = require("../services/adminOperationIdempotency.service");

const router = express.Router();

router.get("/admin/crm/operations-capabilities", requireAuth, requireRole("admin"), async (_req, res) => {
    try {
        await purgeExpiredAdminOperationResults(pool);
        const configured = typeof process.env.JWT_ACCESS_SECRET === "string" && process.env.JWT_ACCESS_SECRET.length >= 32;
        return res.json({ version: 1, inventorySale: configured, renewal: configured, encryptedReplay: configured });
    } catch {
        return res.status(503).json({ message: "Idempotencia administrativa no disponible." });
    }
});

router.get("/admin/inventory", requireAuth, requireRole("admin"), async (req, res) => {
    try {
        const data = await getInventory(req.query || {});
        return res.json(data);
    } catch (e) {
        return res.status(500).json({ message: "Error interno." });
    }
});

router.get("/admin/sales/inventory", requireAuth, requireRole("admin"), async (req, res) => {
    try {
        const data = await getSellableInventory(req.query || {});
        return res.json(data);
    } catch (e) {
        const status = e.status || 500;
        return res.status(status).json({ message: e.message || "Error consultando inventario para venta." });
    }
});

router.get("/admin/inventory/:id/detail", requireAuth, requireRole("admin"), async (req, res) => {
    try {
        const data = await getInventoryAccountDetail(req.params.id);
        return res.json(data);
    } catch (e) {
        const status = e.status || 500;
        return res.status(status).json({ message: e.message || "Error interno." });
    }
});

router.get("/admin/inventory/export", requireAuth, requireRole("admin"), async (req, res) => {
    try {
        const { filename, csv } = await exportInventoryCsv(req.query || {});
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        return res.send(csv);
    } catch (e) {
        return res.status(500).json({ message: "Error exportando CSV." });
    }
});

router.patch("/admin/inventory/:id", requireAuth, requireRole("admin"), async (req, res) => {
    try {
        const out = await patchInventory(req.params.id, req.body || {}, { adminUserId: req.user?.id || null });
        return res.json(out);
    } catch (e) {
        const status = e.status || 500;
        return res.status(status).json({
            message: e.message || "Error interno.",
            code: e.code || undefined,
            ...(e.payload || {}),
        });
    }
});

// ✅ Vender cuenta específica desde inventario
router.post("/admin/inventory/sell", requireAuth, requireRole("admin"), async (req, res) => {
    const rawKey = req.get("Idempotency-Key");
    if (rawKey && !validIdempotencyKey(rawKey)) {
        return res.status(400).json({ message: "La clave idempotente no tiene un formato válido." });
    }
    const operation = rawKey ? {
        actorUserId: req.user.id,
        key: rawKey,
        type: "inventory_sale",
        requestHash: requestFingerprint({ method: "POST", path: "/admin/inventory/sell", body: req.body || {} }),
    } : null;
    try {
        const data = await sellAccountsFromInventory({
            ...(req.body || {}),
            adminUserId: req.user.id,
            ...(operation ? { idempotency: operation } : {}),
        });
        return res.status(201).json(data);
    } catch (e) {
        if (operation && isDuplicateKeyError(e)) {
            const replay = await replayAdminOperation(pool, operation).catch(() => ({ found: false }));
            if (replay.conflict) return res.status(409).json({ code: "idempotency_conflict", message: "La clave ya se usó con otra solicitud." });
            if (replay.expired) return res.status(410).json({ code: "idempotency_result_expired", message: "La venta ya fue procesada; el resultado expiró y no se volverá a cobrar." });
            if (replay.result) return res.status(200).json(replay.result);
        }
        const status = e.status || 500;
        return res.status(status).json({
            message: e.message || "Error interno vendiendo las cuentas.",
            ...(e.payload || {}),
        });
    }
});

router.post("/admin/inventory/:id/sell", requireAuth, requireRole("admin"), async (req, res) => {
    try {
        const adminUserId = req.user.id;
        const accountId = Number(req.params.id);
        const payload = {
            ...req.body,
            adminUserId,
            accountId
        };

        const data = await sellAccountFromInventory(payload);
        return res.status(201).json(data);
    } catch (e) {
        const status = e.status || 500;
        return res.status(status).json({ 
            message: e.message || "Error interno vendiendo cuenta.",
            ...(e.payload || {})
        });
    }
});

module.exports = router;
