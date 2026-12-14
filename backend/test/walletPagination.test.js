const test = require("node:test");
const assert = require("node:assert/strict");
const pool = require("../src/db");
const router = require("../src/routes/wallet");
const route = router.stack.find(layer => layer.route?.path === "/wallet/transactions");
const handler = route.route.stack.at(-1).handle;

function response() {
    return {
        code: 200,
        status(code) { this.code = code; return this; },
        json(body) { this.body = body; },
    };
}

test("wallet binds the user's filters and caps page size", async t => {
    const results = [[{ id: 12 }], [{ total: 125 }], []];
    const query = t.mock.method(pool, "query", async () => [results.shift()]);
    const res = response();
    await handler({ user: { sub: 5 }, query: { page: "2", limit: "500", type: "credit" } }, res);
    assert.equal(res.code, 200);
    assert.equal(res.body.totalPages, 2);
    const calls = query.mock.calls.map(call => call.arguments);
    assert.deepEqual(calls.map(call => call[1]), [[5], [12, "credit"], [12, "credit", 100, 100]]);
    assert.match(calls[2][0], /LIMIT \? OFFSET \?/);
});

test("wallet rejects invalid filters before querying", async t => {
    const query = t.mock.method(pool, "query", async () => [[]]);
    for (const filters of [{ page: "0" }, { limit: "2.5" }, { type: ["credit"] }, { page: "1e50" }]) {
        const res = response();
        await handler({ user: { sub: 5 }, query: filters }, res);
        assert.equal(res.code, 400);
    }
    assert.equal(query.mock.callCount(), 0);
});
