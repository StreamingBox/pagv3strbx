const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const Module = require("node:module");
const express = require("express");

function installMockModule(filename, exports) {
    const resolved = require.resolve(filename);
    const previous = require.cache[resolved];
    const mock = new Module(resolved);
    mock.filename = resolved;
    mock.loaded = true;
    mock.exports = exports;
    require.cache[resolved] = mock;
    return { resolved, previous };
}

test("expiration attend routes commit single releases and continue bulk imports past profile conflicts", async () => {
    const events = [];
    const attendanceCalls = [];
    let existingRows = [];
    let attendanceHandler = async (_conn, args) => ({ isAttended: true, profileDisabled: true, disabledAccountId: 900 });
    const conn = {
        async beginTransaction() { events.push("begin"); },
        async commit() { events.push("commit"); },
        async rollback() { events.push("rollback"); },
        release() { events.push("release"); },
        async query(sql) {
            if (sql.includes("SELECT id FROM subscriptions WHERE id IN")) return [existingRows, []];
            if (sql === "SAVEPOINT attend_expiration_row") events.push("savepoint");
            else if (sql === "ROLLBACK TO SAVEPOINT attend_expiration_row") events.push("rollback-savepoint");
            else if (sql === "RELEASE SAVEPOINT attend_expiration_row") events.push("release-savepoint");
            else throw new Error("Unexpected test query");
            return [[], []];
        },
    };
    const pool = {
        async getConnection() { return conn; },
        async query() { return [[], []]; },
    };
    const mockedModules = [
        installMockModule("../src/middleware/requireAuth", (req, _res, next) => {
            req.user = { id: 42, role: req.headers["x-test-role"] || "admin" };
            next();
        }),
        installMockModule("../src/db", pool),
        installMockModule("../src/services/renewal.service", { renewSubscription: async () => ({}) }),
        installMockModule("../src/services/notificationOutbox.service", { enqueueNotification: async () => ({}) }),
        installMockModule("../src/services/expirationAttendance.service", {
            DISABLE_REASON: "Deshabilitacion automatica al atender vencimiento",
            LEGACY_RELEASE_REASON: "Liberacion automatica al marcar vencimiento como atendido",
            attendExpiration: async (transaction, args) => {
                attendanceCalls.push(args);
                return attendanceHandler(transaction, args);
            },
        }),
    ];
    const routePath = require.resolve("../src/routes/admin.orders");
    const previousRoute = require.cache[routePath];
    delete require.cache[routePath];
    const router = require("../src/routes/admin.orders");
    const app = express();
    app.use(express.json());
    app.use(router);
    const server = http.createServer(app);

    try {
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const baseUrl = `http://127.0.0.1:${server.address().port}/admin/orders`;

        const single = await fetch(`${baseUrl}/812/attend`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ is_attended: true }),
        });
        assert.equal(single.status, 200);
        assert.deepEqual(await single.json(), {
            ok: true,
            isAttended: true,
            profileDisabled: true,
            disabledAccountId: 900,
        });
        assert.deepEqual(events, ["begin", "commit", "release"]);
        assert.deepEqual(attendanceCalls[0], { subscriptionId: 812, adminUserId: 42, isAttended: true });

        events.length = 0;
        attendanceCalls.length = 0;
        existingRows = [{ id: 91 }, { id: 92 }];
        attendanceHandler = async (_transaction, args) => {
            if (args.subscriptionId === 92) {
                const error = new Error("El perfil sigue vinculado a otra suscripcion activa; no se libero.");
                error.status = 409;
                error.code = "PROFILE_IN_USE";
                throw error;
            }
            return { isAttended: true, profileDisabled: true, disabledAccountId: 901 };
        };

        const bulk = await fetch(`${baseUrl}/attend-bulk`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ids: [91, 91, 92] }),
        });
        assert.equal(bulk.status, 200);
        assert.deepEqual(await bulk.json(), {
            ok: true,
            requested: 3,
            unique: 2,
            found: 2,
            updated: 1,
            alreadyAttended: 0,
            processedIds: [91],
            disabledProfiles: 1,
            disabledIds: [91],
            blocked: 1,
            blockedIds: [92],
            notFound: 0,
            notFoundIds: [],
        });
        assert.deepEqual(events, [
            "begin",
            "savepoint", "release-savepoint",
            "savepoint", "rollback-savepoint", "release-savepoint",
            "commit", "release",
        ]);
        assert.deepEqual(attendanceCalls.map((call) => call.subscriptionId), [91, 92]);

        const forbidden = await fetch(`${baseUrl}/813/attend`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-test-role": "user" },
            body: JSON.stringify({ is_attended: true }),
        });
        assert.equal(forbidden.status, 403);
    } finally {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        delete require.cache[routePath];
        if (previousRoute) require.cache[routePath] = previousRoute;
        for (const { resolved, previous } of mockedModules.reverse()) {
            if (previous) require.cache[resolved] = previous;
            else delete require.cache[resolved];
        }
    }
});
