const test = require("node:test");
const assert = require("node:assert/strict");
const migration = require("../src/migrations/069_provider_account_cost_history");

test("provider account cost history migration creates a period table and seeds current values", async () => {
    const calls = [];
    const query = async (sql) => {
        calls.push(sql.replace(/\s+/g, " ").trim());
        return [[], []];
    };

    await migration.up({ query });

    assert.equal(migration.id, "069_provider_account_cost_history");
    assert.equal(calls.length, 2);
    assert.match(calls[0], /CREATE TABLE IF NOT EXISTS provider_account_cost_history/);
    assert.match(calls[0], /UNIQUE KEY uq_provider_account_cost_start/);
    assert.doesNotMatch(calls[0], /ON DELETE CASCADE/);
    assert.match(calls[1], /INSERT IGNORE INTO provider_account_cost_history/);
    assert.match(calls[1], /SELECT id, amount, currency, purchase_date, expires_at/);
    assert.match(calls[1], /WHERE purchase_date <= expires_at/);
});

test("next cost period starts after the current expiry but never before today", () => {
    const { nextProviderCostPeriodStart } = require("../src/services/providerAccounts.service");

    assert.equal(nextProviderCostPeriodStart("2027-01-07", "2026-12-12"), "2027-01-08");
    assert.equal(nextProviderCostPeriodStart("2026-12-10", "2026-12-12"), "2026-12-12");
    assert.equal(nextProviderCostPeriodStart("invalid", "2026-12-12"), null);
});
