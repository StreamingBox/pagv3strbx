const test = require("node:test");
const assert = require("node:assert/strict");

const pool = require("../src/db");
const { patchInventory } = require("../src/services/inventory.service");
const { bogotaDateOnlyToUtcEndOfDay, toSqlDateStart, toSqlDateTime } = require("../src/utils/date");

function createMockConnection() {
    const calls = [];
    const connection = {
        async beginTransaction() {},
        async commit() {},
        async rollback() { this.didRollback = true; },
        release() {},
        async query(sql, params = []) {
            calls.push({ sql, params });
            if (/SELECT pa\.id, pa\.identity_id/.test(sql)) {
                return [[{
                    id: 42,
                    email: "disney@example.test",
                    password: null,
                    access_url: null,
                    pin: null,
                    two_factor_secret: null,
                    profile_number: 3,
                    youtube_channel_name: null,
                    platform_name: "Disney Premium",
                    platform_slug: "disney-premium",
                }]];
            }
            return [{ affectedRows: 1 }, []];
        },
    };
    return { connection, calls };
}

test("editing inventory expiry syncs linked active subscriptions in the same transaction", async () => {
    const originalGetConnection = pool.getConnection;
    const { connection, calls } = createMockConnection();
    pool.getConnection = async () => connection;

    try {
        await patchInventory(42, { expiresAt: "2027-01-01" });

        const expectedInventoryExpiry = toSqlDateTime(bogotaDateOnlyToUtcEndOfDay("2027-01-01"));
        const expectedSubscriptionExpiry = toSqlDateStart("2027-01-01");
        const accountUpdate = calls.find(({ sql }) => /UPDATE platform_accounts/.test(sql));
        const subscriptionUpdate = calls.find(({ sql }) => /UPDATE subscriptions/.test(sql));

        assert.deepEqual(accountUpdate.params, [expectedInventoryExpiry, 42]);
        assert.equal(expectedInventoryExpiry, "2027-01-02 04:59:59");
        assert.match(subscriptionUpdate.sql, /platform_account_id = \?/);
        assert.match(subscriptionUpdate.sql, /status = 'active'/);
        assert.deepEqual(subscriptionUpdate.params, [expectedSubscriptionExpiry, 42]);
        assert.equal(subscriptionUpdate.params[0], "2027-01-01 00:00:00");
        assert.equal(connection.didRollback, undefined);
    } finally {
        pool.getConnection = originalGetConnection;
    }
});

test("clearing inventory expiry also clears the linked active subscription expiry", async () => {
    const originalGetConnection = pool.getConnection;
    const { connection, calls } = createMockConnection();
    pool.getConnection = async () => connection;

    try {
        await patchInventory(42, { expiresAt: "" });

        const accountUpdate = calls.find(({ sql }) => /UPDATE platform_accounts/.test(sql));
        const subscriptionUpdate = calls.find(({ sql }) => /UPDATE subscriptions/.test(sql));
        assert.deepEqual(accountUpdate.params, [null, 42]);
        assert.deepEqual(subscriptionUpdate.params, [null, 42]);
    } finally {
        pool.getConnection = originalGetConnection;
    }
});
