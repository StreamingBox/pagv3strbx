const test = require("node:test");
const assert = require("node:assert/strict");
const { attendExpiration, reactivateDisabledExpiration, DISABLE_REASON } = require("../src/services/expirationAttendance.service");

function fakeConnection({ subscription = {}, account = {}, otherActive = [], previousDisableRows = [], laterReplacements = [], links = [] } = {}) {
    const calls = [];
    const conn = {
        async query(sql, params) {
            calls.push({ sql, params });
            if (sql.includes("FROM subscriptions") && sql.includes("FOR UPDATE") && sql.includes("WHERE id = ?")) {
                return [[{ id: 42, user_id: 7, platform_id: 18, platform_account_id: 10653, status: "active", is_attended: 0, ...subscription }]];
            }
            if (sql.includes("FROM subscriptions") && sql.includes("WHERE platform_account_id = ?")) {
                return [otherActive.filter((row) => Number(row.is_attended || 0) === 0)];
            }
            if (sql.includes("FROM platform_accounts")) return [[{ id: 10653, status: "assigned", assigned_to_user_id: 7, expires_at: "2026-12-03 23:59:59", ...account }]];
            if (sql.includes("FROM account_release_logs")) return [previousDisableRows];
            if (sql.includes("FROM account_replacement_logs")) return [laterReplacements];
            if (sql.includes("FROM credential_links")) return [links];
            if (sql.includes("FROM order_items")) return [[{ order_id: 91, order_code: "ORD-TEST" }]];
            return [{ affectedRows: 1, insertId: 1 }];
        },
    };
    return { conn, calls };
}

test("atender un vencimiento deshabilita el perfil y conserva la venta y su relación histórica", async () => {
    const { conn, calls } = fakeConnection();
    const result = await attendExpiration(conn, { subscriptionId: 42, adminUserId: 3 });

    assert.equal(result.profileDisabled, true);
    assert.equal(result.disabledAccountId, 10653);
    const release = calls.find(({ sql }) => sql.includes("INSERT INTO account_release_logs"));
    assert.ok(release);
    assert.equal(release.params[9], DISABLE_REASON);
    assert.match(release.sql, /forced\)\s*VALUES.*0\)$/s);

    const subscriptionUpdate = calls.find(({ sql }) => sql.includes("UPDATE subscriptions"));
    assert.match(subscriptionUpdate.sql, /status = 'expired'/);
    assert.match(subscriptionUpdate.sql, /is_attended = 1/);
    assert.doesNotMatch(subscriptionUpdate.sql, /platform_account_id\s*=\s*NULL/);
    assert.doesNotMatch(subscriptionUpdate.sql, /status = 'cancelled'/);

    const accountUpdate = calls.find(({ sql }) => sql.includes("UPDATE platform_accounts"));
    assert.match(accountUpdate.sql, /SET status = \?/);
    assert.doesNotMatch(accountUpdate.sql, /assigned_to_user_id\s*=\s*NULL/);
    assert.doesNotMatch(accountUpdate.sql, /assigned_at\s*=\s*NULL/);
    assert.doesNotMatch(accountUpdate.sql, /expires_at =/);
    assert.ok(calls.some(({ sql, params }) => sql.includes("expiration_suspended = 1") && params[1] === 42));
});

test("un vencimiento sin perfil vinculado cambia a vencido, se atiende y retira el enlace", async () => {
    const { conn, calls } = fakeConnection({ subscription: { platform_account_id: null } });
    const result = await attendExpiration(conn, { subscriptionId: 42, adminUserId: 3 });

    assert.deepEqual(result, { isAttended: true, profileDisabled: false, alreadyAttended: false });
    assert.equal(calls.filter(({ sql }) => sql.includes("UPDATE platform_accounts")).length, 0);
    assert.equal(calls.filter(({ sql }) => sql.includes("INSERT INTO account_release_logs")).length, 0);
    assert.equal(calls.find(({ sql }) => sql.includes("UPDATE subscriptions")).sql.includes("status = 'expired'"), true);
    assert.ok(calls.some(({ sql }) => sql.includes("expiration_suspended = 1")));
});

test("no libera un perfil compartido por otra suscripcion activa", async () => {
    const { conn, calls } = fakeConnection({ otherActive: [{ id: 99 }] });

    await assert.rejects(
        attendExpiration(conn, { subscriptionId: 42, adminUserId: 3 }),
        (error) => error.status === 409 && error.code === "PROFILE_IN_USE",
    );
    assert.equal(calls.some(({ sql }) => sql.includes("INSERT INTO account_release_logs")), false);
});

test("una suscripcion activa ya atendida no bloquea el cierre del vencimiento", async () => {
    const { conn, calls } = fakeConnection({
        otherActive: [{ id: 99, is_attended: 1, expires_at: "2026-09-28" }],
    });

    const result = await attendExpiration(conn, { subscriptionId: 42, adminUserId: 3 });

    assert.equal(result.profileDisabled, true);
    const conflictQuery = calls.find(({ sql }) => sql.includes("WHERE platform_account_id = ?"));
    assert.match(conflictQuery.sql, /COALESCE\(is_attended, 0\) = 0/);
    assert.ok(calls.some(({ sql, params }) => sql.includes("expiration_suspended = 1") && params[1] === 42));
});

test("preserva el estado fuera de servicio del perfil", async () => {
    const { conn, calls } = fakeConnection({ account: { status: "down" } });
    await attendExpiration(conn, { subscriptionId: 42, adminUserId: 3 });

    const accountUpdate = calls.find(({ sql }) => sql.includes("UPDATE platform_accounts"));
    assert.equal(accountUpdate.params[0], "down");
});

test("repetir un cierre conserva la misma relación y no duplica el historial", async () => {
    const { conn, calls } = fakeConnection({
        subscription: { is_attended: 1, status: "expired" },
        previousDisableRows: [{ id: 500 }],
    });
    const result = await attendExpiration(conn, { subscriptionId: 42, adminUserId: 3 });

    assert.equal(result.profileDisabled, true);
    assert.equal(result.alreadyAttended, true);
    assert.equal(calls.filter(({ sql }) => sql.includes("INSERT INTO account_release_logs")).length, 0);
    assert.ok(calls.some(({ sql }) => sql.includes("UPDATE platform_accounts SET status = 'expired'")));
    assert.ok(calls.some(({ sql }) => sql.includes("expiration_suspended = 1")));
});

test("restaura una deshabilitación vigente con el mismo enlace", async () => {
    const { conn, calls } = fakeConnection({
        subscription: { status: "expired", is_attended: 1, has_time_remaining: 1, expires_at: "2026-12-15 23:59:59" },
        account: { status: "expired" },
        links: [{ id: 12, token: "original01", expiration_suspended: 1 }],
        previousDisableRows: [{
            id: 500,
            account_id: 10653,
            order_id: 91,
            order_code: "ORD-TEST",
            previous_status: "assigned",
            previous_assigned_to_user_id: 7,
            previous_expires_at: "2026-12-16 04:59:59",
            created_at: "2026-12-02 12:00:00",
        }],
    });

    const result = await reactivateDisabledExpiration(conn, {
        subscriptionId: 42,
        adminUserId: 3,
        publicBaseUrl: "https://streaming.example.test/",
    });

    assert.equal(result.profileReactivated, true);
    assert.equal(result.expiresAt, "2026-12-15 23:59:59");
    assert.equal(result.credentialUrl, "https://streaming.example.test/s/original01");
    assert.match(calls.find(({ sql }) => sql.includes("UPDATE subscriptions")).sql, /status = 'active', is_attended = 0, expiration_hidden_at = NULL/);
    assert.equal(calls.find(({ sql }) => sql.includes("UPDATE platform_accounts")).params[0], "assigned");
    assert.ok(calls.some(({ sql, params }) => sql.includes("SET revoked_at = NULL") && params[0] === 12));
    assert.equal(calls.some(({ sql }) => sql.includes("INSERT INTO credential_links")), false);
    assert.ok(calls.some(({ sql }) => sql.includes("DATE(expires_at) >=")));
});

test("restaura la venta si la cuenta ya conserva su estado y asignacion originales", async () => {
    const { conn, calls } = fakeConnection({
        subscription: { status: "expired", is_attended: 1, has_time_remaining: 1, expires_at: "2026-12-05 23:59:59" },
        account: { status: "assigned", assigned_to_user_id: 7 },
        links: [{ id: 13, token: "original02", expiration_suspended: 1 }],
        previousDisableRows: [{
            id: 500,
            account_id: 10653,
            previous_status: "assigned",
            previous_assigned_to_user_id: 7,
            created_at: "2026-12-03 20:01:44",
        }],
    });

    const result = await reactivateDisabledExpiration(conn, { subscriptionId: 42, adminUserId: 3 });

    assert.equal(result.profileReactivated, true);
    assert.equal(calls.filter(({ sql }) => sql.includes("UPDATE platform_accounts")).length, 0);
    assert.match(calls.find(({ sql }) => sql.includes("UPDATE subscriptions")).sql, /status = 'active'/);
    assert.equal(result.credentialUrl.endsWith("/s/original02"), true);
    assert.ok(calls.some(({ sql }) => sql.includes("SET revoked_at = NULL")));
});

test("no reactiva una venta cuyo tiempo pendiente ya termino", async () => {
    const { conn, calls } = fakeConnection({
        subscription: { status: "expired", is_attended: 1, has_time_remaining: 0 },
    });

    await assert.rejects(
        reactivateDisabledExpiration(conn, { subscriptionId: 42, adminUserId: 3 }),
        (error) => error.status === 409 && error.code === "SUBSCRIPTION_EXPIRED",
    );
    assert.equal(calls.some(({ sql }) => sql.includes("UPDATE subscriptions")), false);
    assert.equal(calls.some(({ sql }) => sql.includes("INSERT INTO credential_links")), false);
});

test("no inventa un enlace si el original ya fue eliminado o revocado manualmente", async () => {
    const { conn, calls } = fakeConnection({
        subscription: { status: "expired", is_attended: 1, has_time_remaining: 1 },
        account: { status: "expired" },
        previousDisableRows: [{
            id: 500, account_id: 10653, previous_status: "assigned",
            previous_assigned_to_user_id: 7, created_at: "2026-12-02 12:00:00",
        }],
    });
    await assert.rejects(
        reactivateDisabledExpiration(conn, { subscriptionId: 42, adminUserId: 3 }),
        (error) => error.code === "ORIGINAL_LINK_MISSING",
    );
    assert.equal(calls.some(({ sql }) => sql.includes("UPDATE subscriptions") || sql.includes("INSERT INTO credential_links")), false);
    assert.match(calls.find(({ sql }) => sql.includes("FROM credential_links")).sql, /revoked_at IS NULL OR expiration_suspended = 1/);
});

test("no reactiva un perfil que fue reemplazado despues de deshabilitarse", async () => {
    const { conn, calls } = fakeConnection({
        subscription: { status: "expired", is_attended: 1, has_time_remaining: 1 },
        account: { status: "expired" },
        previousDisableRows: [{
            id: 500,
            account_id: 10653,
            previous_status: "assigned",
            previous_assigned_to_user_id: 7,
            created_at: "2026-12-02 12:00:00",
        }],
        laterReplacements: [{ id: 501 }],
    });

    await assert.rejects(
        reactivateDisabledExpiration(conn, { subscriptionId: 42, adminUserId: 3 }),
        (error) => error.status === 409 && error.code === "PROFILE_REPLACED",
    );
    assert.equal(calls.some(({ sql }) => sql.includes("UPDATE subscriptions")), false);
    assert.equal(calls.some(({ sql }) => sql.includes("INSERT INTO credential_links")), false);
});

test("no reactiva si cambio la asignacion original del perfil", async () => {
    const { conn, calls } = fakeConnection({
        subscription: { status: "expired", is_attended: 1, has_time_remaining: 1 },
        account: { status: "assigned", assigned_to_user_id: 8 },
        previousDisableRows: [{
            id: 500,
            account_id: 10653,
            previous_status: "assigned",
            previous_assigned_to_user_id: 7,
            created_at: "2026-12-03 20:01:44",
        }],
    });

    await assert.rejects(
        reactivateDisabledExpiration(conn, { subscriptionId: 42, adminUserId: 3 }),
        (error) => error.status === 409 && error.code === "ACCOUNT_CHANGED",
    );
    assert.equal(calls.some(({ sql }) => sql.includes("UPDATE subscriptions")), false);
    assert.equal(calls.some(({ sql }) => sql.includes("INSERT INTO credential_links")), false);
});
