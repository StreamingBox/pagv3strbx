const express = require("express");
const pool = require("../db");
const requireAuth = require("../middleware/requireAuth");

const router = express.Router();

function getRequestUserId(req) {
    const raw = req?.user?.sub ?? req?.user?.id ?? req?.user?.userId ?? null;
    const numeric = Number(raw);
    return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

router.get("/wallet", requireAuth, async (req, res) => {
    try {
        const userId = getRequestUserId(req);
        if (!userId) {
            return res.status(401).json({ message: "No autorizado." });
        }

        const [rows] = await pool.query(
            `
      SELECT
        COALESCE(w.balance, 0) AS balance,
        COALESCE(w.profit_total, 0) AS profit_total,
        u.currency AS currency,
        (
          SELECT COALESCE(SUM(ABS(t.amount)), 0)
          FROM wallet_transactions t
          WHERE t.wallet_id = w.id
            AND t.type = 'purchase'
            AND t.amount < 0
        ) + (
          SELECT COALESCE(SUM(t.amount), 0)
          FROM wallet_transactions t
          WHERE t.wallet_id = w.id
            AND t.type = 'invest_adj'
        ) AS total_invested
      FROM users u
      LEFT JOIN wallets w ON w.user_id = u.id
      WHERE u.id = ?
      LIMIT 1
      `,
            [userId]
        );


        if (!rows.length) {
            return res.status(404).json({ message: "Usuario no encontrado." });
        }

        // Si no existe wallet, opcionalmente la creas aquí (recomendado):
        // const [wRows] = await pool.query("SELECT id FROM wallets WHERE user_id = ? LIMIT 1", [userId]);
        // if (!wRows.length) await pool.query("INSERT INTO wallets (user_id, balance, profit_total, currency) VALUES (?,0,0,?)",[userId, rows[0].currency]);

        return res.json(rows[0]);
    } catch (err) {
        console.error(err);
        return res.status(500).json({ message: "Error interno." });
    }
});

router.get("/wallet/transactions", requireAuth, async (req, res) => {
    try {
        const userId = getRequestUserId(req);
        if (!userId) {
            return res.status(401).json({ message: "No autorizado." });
        }
        const { page = 1, limit = 10, type } = req.query;
        const pageNum = Number(page);
        const limitNum = Math.min(Number(limit), 100);
        const offset = (pageNum - 1) * limitNum;
        if (!Number.isSafeInteger(pageNum) || pageNum < 1 ||
            !Number.isSafeInteger(limitNum) || limitNum < 1 || !Number.isSafeInteger(offset) ||
            (type !== undefined && typeof type !== "string")) {
            return res.status(400).json({ message: "Filtros de movimientos no válidos." });
        }

        const [wRows] = await pool.query("SELECT id FROM wallets WHERE user_id = ? LIMIT 1", [userId]);
        if (!wRows.length) {
            return res.json({ items: [], total: 0, page: pageNum, limit: limitNum, totalPages: 0 });
        }
        const walletId = wRows[0].id;

        let whereClause = "WHERE wallet_id = ?";
        let queryParams = [walletId];

        if (type) {
            whereClause += " AND type = ?";
            queryParams.push(type);
        }

        const [countRows] = await pool.query(`SELECT COUNT(*) as total FROM wallet_transactions ${whereClause}`, queryParams);
        const total = countRows[0].total;

        const [rows] = await pool.query(
            `SELECT id, type, amount, balance_after, reference_type, reference_id, note, created_at
             FROM wallet_transactions 
             ${whereClause} 
             ORDER BY created_at DESC, id DESC
             LIMIT ? OFFSET ?`,
            [...queryParams, limitNum, offset]
        );

        return res.json({
            items: rows,
            total,
            page: pageNum,
            limit: limitNum,
            totalPages: Math.ceil(total / limitNum)
        });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ message: "Error interno." });
    }
});

module.exports = router;
