const test = require("node:test");
const assert = require("node:assert/strict");
const { isCountableLoginAttemptResponse } = require("../src/utils/loginRateLimit");
const express = require("express");
const { rateLimit } = require("express-rate-limit");

test("login limiter counts rejected authentication attempts", () => {
    for (const statusCode of [400, 401, 403, 429]) {
        assert.equal(isCountableLoginAttemptResponse(null, { statusCode }), true);
    }
});

test("many successful logins remain available while rejected attempts are limited", async () => {
    const app = express();
    app.use(rateLimit({ windowMs: 60000, max: 3, skipFailedRequests: true, requestWasSuccessful: isCountableLoginAttemptResponse }));
    app.post("/login", (req, res) => res.sendStatus(req.query.fail ? 401 : 200));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    try {
        const url = `http://127.0.0.1:${server.address().port}/login`;
        for (let i = 0; i < 8; i++) assert.equal((await fetch(url, { method: "POST" })).status, 200);
        for (let i = 0; i < 3; i++) assert.equal((await fetch(`${url}?fail=1`, { method: "POST" })).status, 401);
        assert.equal((await fetch(url, { method: "POST" })).status, 429);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test("login limiter ignores successful logins and internal service failures", () => {
    for (const statusCode of [200, 201, 500, 502, 503, 504]) {
        assert.equal(isCountableLoginAttemptResponse(null, { statusCode }), false);
    }
});
