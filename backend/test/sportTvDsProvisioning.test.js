const test = require("node:test");
const assert = require("node:assert/strict");
const { provisionSportTvDs, finishSportTvDsProvisions, isSportTvDs } = require("../src/services/sportTvDsProvisioning.service");
const { buildDeliveryMessage } = require("../src/utils/deliveryMessage");

function setup() {
    const rows = new Map();
    const db = { async query(sql, args) {
        const ref = sql.startsWith("INSERT") ? args[0] : args.at(-1);
        if (sql.startsWith("INSERT")) {
            if (rows.has(ref)) throw Object.assign(new Error(), { code: "ER_DUP_ENTRY" });
            rows.set(ref, { status: "pending" });
        } else if (sql.startsWith("SELECT")) return [[rows.get(ref)]];
        else if (sql.includes("status='consumed'")) {
            for (const key of args) rows.set(key, { status: "consumed" });
        }
        else if (sql.includes("status='ready'")) {
            Object.assign(rows.get(ref), { status: "ready", result_cipher: args[0], result_iv: args[1], result_tag: args[2] });
        } else if (sql.includes("status='review'")) rows.get(ref).status = "review";
        return [{}];
    } };
    const conn = { async query(sql) {
        assert.ok(sql.startsWith("INSERT INTO platform_accounts"), "checkout must not modify the separate journal");
        return [{ insertId: 42 }];
    } };
    return { db, conn, rows };
}

test("Sport TV DS provisions once and reuses a saved result after a rollback", async () => {
    const oldKey = process.env.SPORT_TV_DS_API_KEY;
    const oldSecret = process.env.JWT_ACCESS_SECRET;
    process.env.SPORT_TV_DS_API_KEY = "fake-test-key";
    process.env.JWT_ACCESS_SECRET = "x".repeat(40);
    try {
        const { db, conn, rows } = setup();
        let calls = 0;
        const fetchImpl = async (url, options) => {
            calls++;
            assert.equal(url, "https://sportvds.shop/api/integrations/users");
            const body = JSON.parse(options.body);
            assert.match(body.username, /^go\d{7}$/);
            assert.deepEqual(body, { username: body.username, durationDays: 30, sessionLimit: 1 });
            return { status: 201, json: async () => ({ username: body.username, password: "test_password",
                durationDays: 30, sessionLimit: 1, expiresAt: new Date(Date.now() + 30 * 86400000).toISOString() }) };
        };
        const options = { reference: "checkout:1:0", platformId: 1, platformName: "Sport TV DS", days: 30, db, fetchImpl };
        const first = await provisionSportTvDs(conn, options);
        const second = await provisionSportTvDs(conn, options);
        assert.equal(calls, 1);
        assert.deepEqual(first, second);
        assert.equal(rows.get(options.reference).result_cipher.includes(Buffer.from("test_password")), false);
        await finishSportTvDsProvisions([options.reference], db);
        assert.equal(rows.get(options.reference).status, "consumed");
    } finally {
        if (oldKey === undefined) delete process.env.SPORT_TV_DS_API_KEY; else process.env.SPORT_TV_DS_API_KEY = oldKey;
        if (oldSecret === undefined) delete process.env.JWT_ACCESS_SECRET; else process.env.JWT_ACCESS_SECRET = oldSecret;
    }
});

test("Sport TV DS does not repeat an ambiguous request", async () => {
    const oldKey = process.env.SPORT_TV_DS_API_KEY;
    const oldSecret = process.env.JWT_ACCESS_SECRET;
    process.env.SPORT_TV_DS_API_KEY = "fake-test-key";
    process.env.JWT_ACCESS_SECRET = "x".repeat(40);
    try {
        const { db, conn, rows } = setup();
        let calls = 0;
        const options = { reference: "checkout:2:0", platformId: 1, platformName: "Sport TV DS", days: 30, db,
            fetchImpl: async () => { calls++; throw new Error("timeout"); } };
        await assert.rejects(provisionSportTvDs(conn, options), { status: 503 });
        await assert.rejects(provisionSportTvDs(conn, options), { status: 503 });
        assert.equal(calls, 1);
        assert.equal(rows.get(options.reference).status, "review");
    } finally {
        if (oldKey === undefined) delete process.env.SPORT_TV_DS_API_KEY; else process.env.SPORT_TV_DS_API_KEY = oldKey;
        if (oldSecret === undefined) delete process.env.JWT_ACCESS_SECRET; else process.env.JWT_ACCESS_SECRET = oldSecret;
    }
});

test("Sport TV DS delivery includes username, URL and device rule", () => {
    assert.equal(isSportTvDs("sport-tv-ds"), true);
    const message = buildDeliveryMessage({ orderCode: "TEST", results: [{ subscriptionId: 1,
        plan: { platform_slug: "sport-tv-ds", platform_name: "Sport TV DS", type: "correo" },
        account: { email: "test_user", password: "test_password" }, expiresAt: "2027-01-15" }] });
    assert.match(message, /Usuario: test_user/);
    assert.match(message, /https:\/\/sportvds.shop\//);
    assert.match(message, /1 pantalla = 1 dispositivo/);
});

test("Sport TV DS hides credential-bearing database errors", async () => {
    const oldKey = process.env.SPORT_TV_DS_API_KEY;
    const oldSecret = process.env.JWT_ACCESS_SECRET;
    process.env.SPORT_TV_DS_API_KEY = "fake-test-key";
    process.env.JWT_ACCESS_SECRET = "x".repeat(40);
    try {
        const { db } = setup();
        const conn = { async query() { throw Object.assign(new Error("test_password"), { sql: "test_password" }); } };
        const fetchImpl = async (_, options) => ({ status: 201, json: async () => ({ username: JSON.parse(options.body).username,
            password: "test_password", durationDays: 30, sessionLimit: 1,
            expiresAt: new Date(Date.now() + 30 * 86400000).toISOString() }) });
        await assert.rejects(provisionSportTvDs(conn, { reference: "checkout:3:0", platformId: 1,
            platformName: "Sport TV DS", days: 30, db, fetchImpl }), error =>
            error.status === 503 && !String(error).includes("test_password") && !error.sql);
    } finally {
        if (oldKey === undefined) delete process.env.SPORT_TV_DS_API_KEY; else process.env.SPORT_TV_DS_API_KEY = oldKey;
        if (oldSecret === undefined) delete process.env.JWT_ACCESS_SECRET; else process.env.JWT_ACCESS_SECRET = oldSecret;
    }
});

test("Sport TV DS retries only confirmed username collisions", async () => {
    const oldKey = process.env.SPORT_TV_DS_API_KEY;
    const oldSecret = process.env.JWT_ACCESS_SECRET;
    process.env.SPORT_TV_DS_API_KEY = "fake-test-key";
    process.env.JWT_ACCESS_SECRET = "x".repeat(40);
    try {
        const { db, conn } = setup();
        const names = [];
        const fetchImpl = async (_, options) => {
            const { username } = JSON.parse(options.body);
            names.push(username);
            if (names.length === 1) return { status: 409 };
            return { status: 201, json: async () => ({ username, password: "test_password",
                durationDays: 30, sessionLimit: 1, expiresAt: new Date(Date.now() + 30 * 86400000).toISOString() }) };
        };
        const account = await provisionSportTvDs(conn, { reference: "checkout:4:0", platformId: 1,
            platformName: "Sport TV DS", days: 30, db, fetchImpl });
        assert.equal(names.length, 2);
        assert.equal(account.email, names[1]);
    } finally {
        if (oldKey === undefined) delete process.env.SPORT_TV_DS_API_KEY; else process.env.SPORT_TV_DS_API_KEY = oldKey;
        if (oldSecret === undefined) delete process.env.JWT_ACCESS_SECRET; else process.env.JWT_ACCESS_SECRET = oldSecret;
    }
});
