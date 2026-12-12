const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_ACCESS_SECRET = "test-only-secret-that-is-at-least-thirty-two-characters";
const operations = require("../src/services/adminOperationIdempotency.service");

test("la huella ignora el orden de las propiedades pero conserva los valores", () => {
    assert.equal(
        operations.requestFingerprint({ method: "post", path: "/sell", body: { b: 2, a: { y: 1, x: 3 } } }),
        operations.requestFingerprint({ method: "POST", path: "/sell", body: { a: { x: 3, y: 1 }, b: 2 } })
    );
    assert.notEqual(
        operations.requestFingerprint({ method: "POST", path: "/sell", body: { a: 4 } }),
        operations.requestFingerprint({ method: "POST", path: "/sell", body: { a: 5 } })
    );
});

test("valida las claves antes de aceptar una operación", () => {
    assert.equal(operations.validIdempotencyKey("crm-sale:1234567890abcd"), true);
    assert.equal(operations.validIdempotencyKey("short"), false);
    assert.equal(operations.validIdempotencyKey("invalid key with spaces"), false);
});

test("cifra y descifra el resultado ligado al actor, clave y tipo de operación", () => {
    const aad = "17:crm-sale:1234567890abcd:inventory_sale";
    const encrypted = operations.__test.encryptResult({ deliveryMessage: "secreto de prueba" }, aad);
    const row = {
        actor_user_id: 17,
        idempotency_key: "crm-sale:1234567890abcd",
        operation_type: "inventory_sale",
        response_cipher: encrypted.ciphertext,
        response_iv: encrypted.iv,
        response_tag: encrypted.tag,
    };
    assert.deepEqual(operations.__test.decryptResult(row), { deliveryMessage: "secreto de prueba" });
    assert.throws(() => operations.__test.decryptResult({ ...row, idempotency_key: "crm-sale:xxxxxxxxxxxx" }));
});

test("reproduce la respuesta cifrada y rechaza clave reutilizada con otro contenido", async () => {
    const operation = {
        actorUserId: 17,
        key: "crm-sale:1234567890abcd",
        type: "inventory_sale",
        requestHash: "a".repeat(64),
    };
    const encrypted = operations.__test.encryptResult(
        { ok: true, deliveryMessage: "credenciales solo en memoria de prueba" },
        `${operation.actorUserId}:${operation.key}:${operation.type}`
    );
    const pool = {
        async query() {
            return [[{
                actor_user_id: operation.actorUserId,
                idempotency_key: operation.key,
                operation_type: operation.type,
                request_hash: operation.requestHash,
                response_cipher: encrypted.ciphertext,
                response_iv: encrypted.iv,
                response_tag: encrypted.tag,
            }]];
        },
    };

    assert.deepEqual(await operations.replayAdminOperation(pool, operation), {
        found: true,
        result: { ok: true, deliveryMessage: "credenciales solo en memoria de prueba" },
    });
    assert.deepEqual(await operations.replayAdminOperation(pool, { ...operation, requestHash: "b".repeat(64) }), {
        found: true,
        conflict: true,
    });
});

test("una respuesta expirada no se puede volver a revelar ni volver a cobrar con la misma clave", async () => {
    const operation = {
        actorUserId: 17,
        key: "crm-sale:1234567890abcd",
        type: "inventory_sale",
        requestHash: "a".repeat(64),
    };
    const encrypted = operations.__test.encryptResult(
        { ok: true, deliveryMessage: "dato secreto de prueba" },
        `${operation.actorUserId}:${operation.key}:${operation.type}`
    );
    const pool = {
        async query() {
            return [[{
                actor_user_id: operation.actorUserId,
                idempotency_key: operation.key,
                operation_type: operation.type,
                request_hash: operation.requestHash,
                response_cipher: encrypted.ciphertext,
                response_iv: encrypted.iv,
                response_tag: encrypted.tag,
                result_expired: 1,
            }]];
        },
    };
    assert.deepEqual(await operations.replayAdminOperation(pool, operation), { found: true, expired: true });
});
