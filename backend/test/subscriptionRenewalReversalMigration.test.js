const test = require("node:test");
const assert = require("node:assert/strict");

const migration = require("../src/migrations/068_subscription_renewal_reversals");

test("renewal reversal migration adds the snapshots and audit fields idempotently", async () => {
    const calls = [];
    await migration.up({ query: async (sql, params, options) => calls.push({ sql, params, options }) });

    assert.equal(migration.id, "068_subscription_renewal_reversals");
    for (const column of [
        "previous_subscription_expires_at DATE NULL",
        "state_before_json JSON NULL",
        "state_after_json JSON NULL",
        "reversed_at DATETIME NULL",
        "reversed_by_user_id INT NULL",
        "reversal_wallet_transaction_id BIGINT NULL",
        "reversal_sales_adjustment_id BIGINT UNSIGNED NULL",
    ]) {
        assert.ok(calls.some(({ sql }) => sql.includes(`ADD COLUMN ${column}`)), `missing ${column}`);
    }
    assert.ok(calls.some(({ sql, options }) => sql.includes("CREATE INDEX idx_renewal_logs_reversed_at")
        && options.ignoreCodes.includes("ER_DUP_KEYNAME")));
});
