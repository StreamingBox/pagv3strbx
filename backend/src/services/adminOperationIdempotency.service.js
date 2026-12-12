const crypto = require("node:crypto");

const RESULT_TTL_DAYS = 30;
const ALLOWED_KEY = /^[A-Za-z0-9._:-]{16,128}$/;

function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
        Object.keys(value).sort().map((key) => [key, canonicalize(value[key])])
    );
}

function requestFingerprint({ method, path, body }) {
    return crypto.createHash("sha256")
        .update(JSON.stringify(canonicalize({ method: String(method).toUpperCase(), path, body })))
        .digest("hex");
}

function validIdempotencyKey(value) {
    return typeof value === "string" && ALLOWED_KEY.test(value);
}

function encryptionKey() {
    const secret = process.env.JWT_ACCESS_SECRET;
    if (typeof secret !== "string" || secret.length < 32) {
        throw new Error("JWT_ACCESS_SECRET no permite cifrar el resultado idempotente.");
    }
    return crypto.createHmac("sha256", secret)
        .update("strbx:admin-operation-idempotency:v1")
        .digest();
}

function encryptResult(result, aad) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
    cipher.setAAD(Buffer.from(aad, "utf8"));
    const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(result), "utf8"),
        cipher.final(),
    ]);
    return { ciphertext, iv, tag: cipher.getAuthTag() };
}

function decryptResult(row) {
    const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), row.response_iv);
    decipher.setAAD(Buffer.from(`${row.actor_user_id}:${row.idempotency_key}:${row.operation_type}`, "utf8"));
    decipher.setAuthTag(row.response_tag);
    const plaintext = Buffer.concat([
        decipher.update(row.response_cipher),
        decipher.final(),
    ]).toString("utf8");
    return JSON.parse(plaintext);
}

async function beginAdminOperation(conn, operation) {
    await conn.query(
        `INSERT INTO admin_operation_idempotency
            (actor_user_id, idempotency_key, operation_type, request_hash, created_at, result_expires_at)
         VALUES (?, ?, ?, ?, UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ${RESULT_TTL_DAYS} DAY))`,
        [operation.actorUserId, operation.key, operation.type, operation.requestHash]
    );
}

async function completeAdminOperation(conn, operation, result, references = {}) {
    const aad = `${operation.actorUserId}:${operation.key}:${operation.type}`;
    const encrypted = encryptResult(result, aad);
    const [updated] = await conn.query(
        `UPDATE admin_operation_idempotency
         SET response_cipher = ?, response_iv = ?, response_tag = ?, order_id = ?, subscription_id = ?, completed_at = UTC_TIMESTAMP()
         WHERE actor_user_id = ? AND idempotency_key = ? AND operation_type = ? AND request_hash = ?`,
        [
            encrypted.ciphertext,
            encrypted.iv,
            encrypted.tag,
            references.orderId || null,
            references.subscriptionId || null,
            operation.actorUserId,
            operation.key,
            operation.type,
            operation.requestHash,
        ]
    );
    if (!updated?.affectedRows) throw new Error("No se pudo guardar el resultado idempotente.");
}

async function replayAdminOperation(pool, operation) {
    const [rows] = await pool.query(
        `SELECT actor_user_id, idempotency_key, operation_type, request_hash,
                response_cipher, response_iv, response_tag,
                result_expires_at <= UTC_TIMESTAMP() AS result_expired
         FROM admin_operation_idempotency
         WHERE actor_user_id = ? AND idempotency_key = ?
         LIMIT 1`,
        [operation.actorUserId, operation.key]
    );
    const row = rows?.[0];
    if (!row) return { found: false };
    if (row.operation_type !== operation.type || row.request_hash !== operation.requestHash) {
        return { found: true, conflict: true };
    }
    if (Number(row.result_expired) === 1 || !row.response_cipher || !row.response_iv || !row.response_tag) {
        return { found: true, expired: true };
    }
    try {
        return { found: true, result: decryptResult(row) };
    } catch {
        return { found: true, expired: true };
    }
}

async function purgeExpiredAdminOperationResults(pool) {
    await pool.query(
        `UPDATE admin_operation_idempotency
         SET response_cipher = NULL, response_iv = NULL, response_tag = NULL
         WHERE result_expires_at < UTC_TIMESTAMP() AND response_cipher IS NOT NULL`
    );
}

function isDuplicateKeyError(error) {
    return error?.code === "ER_DUP_ENTRY" || Number(error?.errno) === 1062;
}

module.exports = {
    beginAdminOperation,
    completeAdminOperation,
    isDuplicateKeyError,
    purgeExpiredAdminOperationResults,
    replayAdminOperation,
    requestFingerprint,
    validIdempotencyKey,
    __test: { canonicalize, encryptResult, decryptResult },
};
