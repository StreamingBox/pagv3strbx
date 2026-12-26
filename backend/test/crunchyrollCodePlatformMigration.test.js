const assert = require("node:assert/strict");
const test = require("node:test");
const migration = require("../src/migrations/074_crunchyroll_code_platform");

test("seeds Crunchyroll approval settings when the platform is not configured", async () => {
    const calls = [];
    await migration.up({ query: async (sql, params = []) => {
        calls.push({ sql, params });
        return sql.startsWith("SELECT") ? [[]] : [{}];
    } });
    assert.match(calls[1].sql, /INSERT INTO code_platforms/);
    assert.deepEqual(calls[1].params, ["crunchyroll", "Crunchyroll", "crunchyroll.com", "(?!)", 120]);
});

test("updates an existing Crunchyroll code row without duplicating it", async () => {
    const calls = [];
    await migration.up({ query: async (sql, params = []) => {
        calls.push({ sql, params });
        return sql.startsWith("SELECT") ? [[{ id: 77 }]] : [{}];
    } });
    assert.equal(calls.length, 2);
    assert.match(calls[1].sql, /UPDATE code_platforms/);
    assert.deepEqual(calls[1].params, ["Crunchyroll", "crunchyroll.com", "(?!)", 120, 77]);
});
