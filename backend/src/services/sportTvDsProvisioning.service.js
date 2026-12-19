const crypto = require("node:crypto");
const fs = require("node:fs");
const mysql = require("mysql2/promise");
const { buildDbConfig } = require("../utils/dbConfig");
const { addDaysBogotaDateOnly, bogotaDateOnlyToUtcEndOfDay, toSqlDateTime } = require("../utils/date");

const ENDPOINT = "https://sportvds.shop/api/integrations/users";
const ACCESS_URL = "https://sportvds.shop/";
let journalPool;

function isSportTvDs(slug) {
    return String(slug || "").toLowerCase() === "sport-tv-ds";
}

function apiKey() {
    if (process.env.SPORT_TV_DS_API_KEY) return process.env.SPORT_TV_DS_API_KEY.trim();
    try { return fs.readFileSync("/run/secrets/sport-tv-ds-key", "utf8").trim(); } catch { return ""; }
}

function isSportTvDsConfigured() {
    return Boolean(apiKey() && process.env.JWT_ACCESS_SECRET?.length >= 32);
}

function journal() {
    // Separate connections keep the provisioning journal durable across checkout rollbacks.
    if (!journalPool) journalPool = mysql.createPool({ ...buildDbConfig(), connectionLimit: 2, maxIdle: 2 });
    return journalPool;
}

function cipherKey() {
    const secret = process.env.JWT_ACCESS_SECRET;
    if (!secret || secret.length < 32) throw new Error("Configuración de cifrado no disponible.");
    return crypto.createHmac("sha256", secret).update("strbx:sport-tv-ds-provision:v1").digest();
}

function encrypt(value, reference) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", cipherKey(), iv);
    cipher.setAAD(Buffer.from(reference));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return { ciphertext, iv, tag: cipher.getAuthTag() };
}

function decrypt(row, reference) {
    const cipher = crypto.createDecipheriv("aes-256-gcm", cipherKey(), row.result_iv);
    cipher.setAAD(Buffer.from(reference));
    cipher.setAuthTag(row.result_tag);
    return JSON.parse(Buffer.concat([cipher.update(row.result_cipher), cipher.final()]).toString("utf8"));
}

function unavailable() {
    const error = new Error("No se pudo generar el acceso de Sport TV DS. Contacta al administrador antes de reintentar.");
    error.status = 503;
    return error;
}

function provisionExpiry(data, days, now = new Date()) {
    if (data.startsOnFirstLogin === true && data.expiresAt === null) {
        // The provider starts on first login; the storefront uses its normal
        // purchase-based contractual deadline, not a claimed provider expiry.
        return bogotaDateOnlyToUtcEndOfDay(addDaysBogotaDateOnly(days, now)).toISOString();
    }
    const expiry = typeof data.expiresAt === "string" ? Date.parse(data.expiresAt) : NaN;
    if (data.startsOnFirstLogin === true || !Number.isFinite(expiry) || expiry <= now.getTime()) return null;
    return new Date(expiry).toISOString();
}

async function provisionSportTvDs(conn, { reference, platformId, platformName, days, db = journal(), fetchImpl = fetch }) {
    const key = apiKey();
    if (!key || !reference || days !== 30) throw unavailable();
    cipherKey();
    let created = false;
    try {
        await db.query("INSERT INTO sport_tv_ds_provisions (provision_key, status) VALUES (?, 'pending')", [reference]);
        created = true;
    } catch (error) {
        if (error.code !== "ER_DUP_ENTRY") throw error;
    }

    let access;
    if (created) {
        try {
            const response = await fetchImpl(ENDPOINT, {
                method: "POST",
                headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
                body: JSON.stringify({ durationDays: days, sessionLimit: 1 }),
                signal: AbortSignal.timeout(12000),
                redirect: "error",
            });
            if (response.status !== 201) throw unavailable();
            const data = await response.json();
            const expiresAt = provisionExpiry(data, days);
            if (typeof data.username !== "string" || !/^[A-Z]{2,6}\d{3}$/.test(data.username)
                || typeof data.password !== "string" || !/^\d{4}$/.test(data.password)
                || data.role !== "user"
                || data.sessionLimit !== 1 || data.durationDays !== days
                || !expiresAt) throw unavailable();
            access = { username: data.username, password: data.password, expiresAt };
            const encrypted = encrypt(access, reference);
            await db.query(`UPDATE sport_tv_ds_provisions SET status='ready', result_cipher=?, result_iv=?, result_tag=?
                WHERE provision_key=? AND status='pending'`, [encrypted.ciphertext, encrypted.iv, encrypted.tag, reference]);
        } catch {
            // A timeout may have created a remote user. Never repeat an ambiguous request.
            await db.query("UPDATE sport_tv_ds_provisions SET status='review' WHERE provision_key=? AND status='pending'", [reference]).catch(() => {});
            throw unavailable();
        }
    } else {
        const [[row]] = await db.query("SELECT * FROM sport_tv_ds_provisions WHERE provision_key=?", [reference]);
        if (!row || row.status !== "ready") throw unavailable();
        access = decrypt(row, reference);
        if (Date.parse(access.expiresAt) <= Date.now()) throw unavailable();
    }

    let account;
    try {
        [account] = await conn.query(`INSERT INTO platform_accounts
            (platform_id, platform_name, email, password, access_url, status, expires_at)
            VALUES (?, ?, ?, ?, ?, 'available', ?)`,
        [platformId, platformName, access.username, access.password, ACCESS_URL, toSqlDateTime(new Date(access.expiresAt))]);
    } catch {
        // Database errors can contain the interpolated SQL, including credentials.
        throw unavailable();
    }
    return { id: account.insertId, email: access.username, password: access.password, access_url: ACCESS_URL,
        expires_at: toSqlDateTime(new Date(access.expiresAt)), delivered_platform_name: platformName };
}

async function finishSportTvDsProvisions(references, db = journal()) {
    if (!references.length) return;
    // The checkout snapshot predates journal writes on the separate connection.
    // Clear encrypted results only after the order and idempotency record commit.
    await db.query(`UPDATE sport_tv_ds_provisions SET status='consumed', result_cipher=NULL,
        result_iv=NULL, result_tag=NULL WHERE status='ready' AND provision_key IN (${references.map(() => "?").join(",")})`, references);
}

module.exports = { isSportTvDs, isSportTvDsConfigured, provisionSportTvDs, finishSportTvDsProvisions,
    ACCESS_URL, __test: { encrypt, decrypt } };
