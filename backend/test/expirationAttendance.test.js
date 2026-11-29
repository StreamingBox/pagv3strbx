const test = require("node:test");
const assert = require("node:assert/strict");
const { attendExpiration, RELEASE_REASON } = require("../src/services/expirationAttendance.service");

function fakeConnection({ subscription = {}, account = {}, otherActive = [] } = {}) {
    const calls = [];
    const conn = {
        async query(sql, params) {
            calls.push({ sql, params });
            if (sql.includes("FROM subscriptions") && sql.includes("FOR UPDATE") && sql.includes("WHERE id = ?")) {
                return [[{ id: 42, user_id: 7, platform_id: 18, platform_account_id: 10653, status: "active", is_attended: 0, ...subscription }]];
            }
            if (sql.includes("FROM subscriptions") && sql.includes("WHERE platform_account_id = ?")) return [otherActive];
            if (sql.includes("FROM platform_accounts")) return [[{ id: 10653, status: "assigned", assigned_to_user_id: 7, expires_at: "2026-12-03 23:59:59", ...account }]];
            if (sql.includes("FROM account_release_logs")) return [[]];
            if (sql.includes("FROM order_items")) return [[{ order_id: 91, order_code: "ORD-TEST" }]];
            return [{ affectedRows: 1, insertId: 1 }];
        },
    };
    return { conn, calls };
}

test("atender un vencimiento libera y desvincula el perfil sin cancelar ni reembolsar la venta", async () => {
    const { conn, calls } = fakeConnection();
    const result = await attendExpiration(conn, { subscriptionId: 42, adminUserId: 3 });

    assert.equal(result.profileReleased, true);
    assert.equal(result.releasedAccountId, 10653);
    const release = calls.find(({ sql }) => sql.includes("INSERT INTO account_release_logs"));
    assert.ok(release);
    assert.equal(release.params[9], RELEASE_REASON);
    assert.match(release.sql, /forced\)\s*VALUES.*0\)$/s);

    const subscriptionUpdate = calls.find(({ sql }) => sql.includes("UPDATE subscriptions"));
    assert.match(subscriptionUpdate.sql, /platform_account_id = NULL/);
    assert.match(subscriptionUpdate.sql, /status = 'expired'/);
    assert.doesNotMatch(subscriptionUpdate.sql, /status = 'cancelled'/);

    const accountUpdate = calls.find(({ sql }) => sql.includes("UPDATE platform_accounts"));
    assert.match(accountUpdate.sql, /assigned_to_user_id = NULL/);
    assert.match(accountUpdate.sql, /assigned_at = NULL/);
    assert.doesNotMatch(accountUpdate.sql, /expires_at =/);
});

test("un vencimiento sin perfil vinculado solo se marca como atendido", async () => {
    const { conn, calls } = fakeConnection({ subscription: { platform_account_id: null } });
    const result = await attendExpiration(conn, { subscriptionId: 42, adminUserId: 3 });

    assert.deepEqual(result, { isAttended: true, profileReleased: false, alreadyAttended: false });
    assert.equal(calls.filter(({ sql }) => sql.includes("UPDATE platform_accounts")).length, 0);
    assert.equal(calls.filter(({ sql }) => sql.includes("INSERT INTO account_release_logs")).length, 0);
});

test("no libera un perfil compartido por otra suscripcion activa", async () => {
    const { conn, calls } = fakeConnection({ otherActive: [{ id: 99 }] });

    await assert.rejects(
        attendExpiration(conn, { subscriptionId: 42, adminUserId: 3 }),
        (error) => error.status === 409 && error.code === "PROFILE_IN_USE",
    );
    assert.equal(calls.some(({ sql }) => sql.includes("INSERT INTO account_release_logs")), false);
});

test("preserva el perfil fuera de servicio al liberar la suscripcion", async () => {
    const { conn, calls } = fakeConnection({ account: { status: "down" } });
    await attendExpiration(conn, { subscriptionId: 42, adminUserId: 3 });

    const accountUpdate = calls.find(({ sql }) => sql.includes("UPDATE platform_accounts"));
    assert.equal(accountUpdate.params[0], "down");
});
