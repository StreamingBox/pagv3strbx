const test = require("node:test");
const assert = require("node:assert/strict");
const { API_SENDERS, sendEmailViaApi } = require("../src/services/emailApi.service");

const env = {
    MAIL_API_MODE: "production",
    MAIL_API_KEY: "fake-production-key",
};

function apiResponse(result = {}) {
    return { ok: true, status: 202, json: async () => ({
        id: "42",
        status: "queued",
        ...result,
    }) };
}

test("each event category uses its sender and delivers to the requested customer", async () => {
    assert.deepEqual(API_SENDERS, {
        default: "restablecimiento@strbx.com.co",
        sales: "ventas@strbx.com.co",
        topup: "recargas@strbx.com.co",
        stock: "stock@strbx.com.co",
        support: "soporte@strbx.com.co",
        newsletter: "novedades@strbx.com.co",
    });

    for (const [kind, from] of Object.entries(API_SENDERS)) {
        let request;
        const result = await sendEmailViaApi({
            kind,
            message: { from: `Streaming Box <${from}>`, to: "customer@example.test", subject: "Prueba", text: "Contenido ficticio" },
            eventId: `event-${kind}`,
            env,
            fetchImpl: async (url, options) => {
                request = { url, options };
                return apiResponse();
            },
        });
        assert.equal(result.sent, true);
        assert.equal(result.mode, "production");
        assert.equal(result.to, "customer@example.test");
        assert.equal(result.providerStatus, "queued");
        assert.equal(request.url, "https://email.strbx.com.co/api/v1/emails");
        assert.equal(request.options.headers.Authorization, "Bearer fake-production-key");
        assert.ok(request.options.headers["Idempotency-Key"].startsWith("mail-api-"));
        assert.deepEqual(JSON.parse(request.options.body), {
            from,
            fromName: "Streaming Box",
            to: "customer@example.test",
            replyTo: "soporte@strbx.com.co",
            subject: "Prueba",
            text: "Contenido ficticio",
        });
    }
});

test("production preserves the recipient and the designed HTML", async () => {
    let payload;
    const result = await sendEmailViaApi({
        kind: "support",
        message: {
            from: "Streaming Box Soporte <soporte@strbx.com.co>",
            to: "customer@example.test",
            replyTo: "customer@example.test",
            subject: "Caso recibido",
            text: "Contenido de prueba",
            html: "<main>HTML</main>",
        },
        eventId: "support-case-123",
        env,
        fetchImpl: async (_url, options) => {
            payload = JSON.parse(options.body);
            return apiResponse();
        },
    });
    assert.equal(payload.to, "customer@example.test");
    assert.equal(payload.replyTo, "soporte@strbx.com.co");
    assert.equal(payload.html, "<main>HTML</main>");
    assert.equal(result.id, "42");
    assert.equal(result.to, "customer@example.test");
});

test("outbox retries keep the idempotency key stable for the same event", async () => {
    const keys = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
        await sendEmailViaApi({
            kind: "sales",
            message: { to: "customer@example.test", subject: "Orden", text: "Entrega" },
            eventId: "notification:98",
            env,
            fetchImpl: async (_url, options) => {
                keys.push(options.headers["Idempotency-Key"]);
                return apiResponse();
            },
        });
    }
    assert.equal(keys[0], keys[1]);
});

test("small inline images are embedded in HTML instead of MIME attachments", async () => {
    let payload;
    await sendEmailViaApi({
        kind: "support",
        message: {
            to: "customer@example.test",
            subject: "Caso resuelto",
            html: '<img src="cid:proof@strbx.com.co">',
            attachments: [{
                cid: "proof@strbx.com.co",
                contentType: "image/png",
                contentDisposition: "inline",
                content: Buffer.from("fake-image"),
            }],
        },
        env,
        fetchImpl: async (_url, options) => {
            payload = JSON.parse(options.body);
            return apiResponse();
        },
    });
    assert.match(payload.html, /^<img src="data:image\/png;base64,/);
    assert.doesNotMatch(payload.html, /cid:/);
});

test("oversized inline images fail before making an API request", async () => {
    let calls = 0;
    await assert.rejects(sendEmailViaApi({
        kind: "support",
        message: {
            to: "customer@example.test",
            subject: "Caso resuelto",
            html: '<img src="cid:proof@strbx.com.co">',
            attachments: [{
                cid: "proof@strbx.com.co",
                contentType: "image/png",
                contentDisposition: "inline",
                content: Buffer.alloc(24 * 1024),
            }],
        },
        env,
        fetchImpl: async () => { calls += 1; return apiResponse(); },
    }), /mail_api_body_exceeds_32kb/);
    assert.equal(calls, 0);
});

test("combined JSON body over the API limit fails before making a request", async () => {
    let calls = 0;
    await assert.rejects(sendEmailViaApi({
        kind: "support",
        message: {
            to: "customer@example.test",
            subject: "Caso de soporte",
            text: "t".repeat(18 * 1024),
            html: `<main>${"h".repeat(18 * 1024)}</main>`,
        },
        env,
        fetchImpl: async () => { calls += 1; return apiResponse(); },
    }), /mail_api_body_exceeds_32kb/);
    assert.equal(calls, 0);
});

test("API failures, test mode, and recipient rewrites are never reported as sent", async () => {
    const message = { to: "customer@example.test", subject: "Prueba", text: "Texto" };
    await assert.rejects(sendEmailViaApi({
        kind: "default", message, env,
        fetchImpl: async () => ({ ok: false, status: 503 }),
    }), (error) => error.message === "mail_api_rejected" && error.status === 503);
    await assert.rejects(sendEmailViaApi({
        kind: "default", message, env,
        fetchImpl: async () => apiResponse({ status: "failed" }),
    }), /mail_api_delivery_failed/);
    await assert.rejects(sendEmailViaApi({
        kind: "default", message, env,
        fetchImpl: async () => apiResponse({ mode: "test", to: "test@example.test" }),
    }), /mail_api_mode_unconfirmed/);
    await assert.rejects(sendEmailViaApi({
        kind: "default", message, env,
        fetchImpl: async () => apiResponse({ mode: "production", to: "other@example.test" }),
    }), /mail_api_recipient_mismatch/);
    await assert.rejects(sendEmailViaApi({
        kind: "default", message, env,
        fetchImpl: async () => apiResponse({ mode: "unknown" }),
    }), /mail_api_mode_unconfirmed/);
});

test("missing production mode or API key fails closed without network access", async () => {
    let calls = 0;
    const fetchImpl = async () => { calls += 1; return apiResponse(); };
    const message = { to: "customer@example.test", subject: "Prueba", text: "Texto" };
    await assert.rejects(sendEmailViaApi({ kind: "default", message, env: {}, fetchImpl }), /mail_api_production_mode_required/);
    await assert.rejects(sendEmailViaApi({ kind: "default", message, env: { ...env, MAIL_API_MODE: "test" }, fetchImpl }), /mail_api_production_mode_required/);
    await assert.rejects(sendEmailViaApi({ kind: "default", message, env: { ...env, MAIL_API_KEY: "" }, fetchImpl }), /mail_api_key_missing/);
    assert.equal(calls, 0);
});
