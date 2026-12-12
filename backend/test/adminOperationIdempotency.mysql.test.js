const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const mysql = require("mysql2/promise");

const databaseUrl = process.env.MYSQL_TEST_URL;

test("la reserva idempotente serializa dos llamadas concurrentes en MariaDB", {
    skip: !databaseUrl ? "Define MYSQL_TEST_URL con una base desechable" : false,
}, async () => {
    const parsed = new URL(databaseUrl);
    const requestedDatabase = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
    assert.match(requestedDatabase, /test|integration/i, "MYSQL_TEST_URL debe apuntar a una base de pruebas");
    parsed.pathname = "/";
    const admin = mysql.createPool(parsed.toString());
    const database = "admin_operation_test_" + process.pid + "_" + crypto.randomBytes(4).toString("hex");
    const quote = String.fromCharCode(96);
    assert.match(database, /^[a-z0-9_]+$/);
    await admin.query("CREATE DATABASE " + quote + database + quote + " CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    const scopedUrl = new URL(databaseUrl);
    scopedUrl.pathname = "/" + database;
    const pool = mysql.createPool(scopedUrl.toString(), { connectionLimit: 4 });

    process.env.JWT_ACCESS_SECRET = "integration-only-secret-with-more-than-thirty-two-characters";
    const operations = require("../src/services/adminOperationIdempotency.service");
    const migration = require("../src/migrations/069_admin_operation_idempotency");

    try {
        await migration.up({ query: (sql) => pool.query(sql) });

        const operation = {
            actorUserId: 812,
            key: "crm-sale:" + crypto.randomUUID(),
            type: "inventory_sale",
            requestHash: "a".repeat(64),
        };
        const owner = await pool.getConnection();
        const duplicate = await pool.getConnection();
        try {
            await owner.beginTransaction();
            await operations.beginAdminOperation(owner, operation);
            await operations.completeAdminOperation(owner, operation, {
                orderId: 9051,
                deliveryMessage: "credenciales ficticias de integración",
            }, { orderId: 9051 });

            let duplicateSettled = false;
            const competingInsert = operations.beginAdminOperation(duplicate, operation)
                .then(() => ({ inserted: true }), (error) => ({ error }))
                .finally(() => { duplicateSettled = true; });

            await new Promise((resolve) => setTimeout(resolve, 150));
            assert.equal(duplicateSettled, false, "la segunda inserción debe esperar la reserva no confirmada");
            await owner.commit();

            const competingResult = await competingInsert;
            assert.equal(competingResult.error?.code, "ER_DUP_ENTRY");
            const replay = await operations.replayAdminOperation(pool, operation);
            assert.deepEqual(replay, {
                found: true,
                result: {
                    orderId: 9051,
                    deliveryMessage: "credenciales ficticias de integración",
                },
            });
            assert.deepEqual(await operations.replayAdminOperation(pool, {
                ...operation,
                requestHash: "b".repeat(64),
            }), { found: true, conflict: true });
        } finally {
            await owner.rollback().catch(() => {});
            await duplicate.rollback().catch(() => {});
            owner.release();
            duplicate.release();
        }

        const rollbackOperation = {
            actorUserId: 812,
            key: "crm-sale:" + crypto.randomUUID(),
            type: "inventory_sale",
            requestHash: "c".repeat(64),
        };
        const first = await pool.getConnection();
        const retry = await pool.getConnection();
        try {
            await first.beginTransaction();
            await operations.beginAdminOperation(first, rollbackOperation);
            await operations.completeAdminOperation(first, rollbackOperation, { orderId: 9052 });
            await first.rollback();

            await retry.beginTransaction();
            await operations.beginAdminOperation(retry, rollbackOperation);
            await retry.rollback();
        } finally {
            first.release();
            retry.release();
        }
    } finally {
        await pool.end();
        await admin.query("DROP DATABASE " + quote + database + quote);
        await admin.end();
    }
});
