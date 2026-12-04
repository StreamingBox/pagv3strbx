const test = require("node:test");
const assert = require("node:assert/strict");
const { MIRROR_SENDERS, sendTestMailCopy, wrapMailTransporter } = require("../src/services/emailTestMirror.service");

const env = {
    MAIL_MIRROR_ENABLED: "true",
    MAIL_MIRROR_API_KEY: "fake-test-key",
    MAIL_MIRROR_TO: "qa@example.test",
};

test("test mirror maps each mail category to its dedicated sender and fixed recipient", async () => {
    const expected = {
        default: "restablecimiento@strbx.com.co",
        sales: "ventas@strbx.com.co",
        topup: "recargas@strbx.com.co",
        stock: "stock@strbx.com.co",
        support: "soporte@strbx.com.co",
        newsletter: "novedades@strbx.com.co",
    };
    assert.deepEqual(MIRROR_SENDERS, expected);

    for (const [kind, from] of Object.entries(expected)) {
        let request;
        const result = await sendTestMailCopy({
            kind,
            message: { subject: "Prueba", text: "Contenido ficticio" },
            messageId: `message-${kind}`,
            env,
            fetchImpl: async (url, options) => {
                request = { url, options };
                return { ok: true, status: 202, json: async () => ({ status: "accepted", accepted_by_mx: true }) };
            },
        });
        assert.equal(result.sent, true);
        assert.equal(result.providerStatus, "accepted");
        assert.equal(result.acceptedByMx, true);
        assert.equal(request.url, "https://email.strbx.com.co/api/v1/emails");
        assert.equal(request.options.headers.Authorization, "Bearer fake-test-key");
        assert.ok(request.options.headers["Idempotency-Key"].startsWith("mail-mirror-"));
        assert.deepEqual(JSON.parse(request.options.body), {
            from,
            to: "qa@example.test",
            replyTo: "soporte@strbx.com.co",
            subject: "Prueba",
            text: "Contenido ficticio",
        });
    }
});

test("mirror forwards HTML, plain text, and the original sender display name", async () => {
    let payload;
    const result = await sendTestMailCopy({
        kind: "support",
        message: {
            from: "Streaming Box Soporte <soporte@strbx.com.co>",
            subject: "Caso recibido",
            text: "Contenido en texto",
            html: "<main><strong>Contenido HTML</strong></main>",
        },
        messageId: "support-html-copy",
        env,
        fetchImpl: async (_url, options) => {
            payload = JSON.parse(options.body);
            return { ok: true, status: 202 };
        },
    });

    assert.equal(result.sent, true);
    assert.deepEqual(payload, {
        from: "soporte@strbx.com.co",
        to: "qa@example.test",
        replyTo: "soporte@strbx.com.co",
        subject: "Caso recibido",
        fromName: "Streaming Box Soporte",
        text: "Contenido en texto",
        html: "<main><strong>Contenido HTML</strong></main>",
    });
});

test("mirror accepts HTML-only messages supported by the email API", async () => {
    let payload;
    await sendTestMailCopy({
        kind: "default",
        message: { subject: "HTML only", html: "<p>Contenido</p>" },
        env,
        fetchImpl: async (_url, options) => {
            payload = JSON.parse(options.body);
            return { ok: true, status: 202 };
        },
    });

    assert.deepEqual(payload, {
        from: "restablecimiento@strbx.com.co",
        to: "qa@example.test",
        replyTo: "soporte@strbx.com.co",
        subject: "HTML only",
        html: "<p>Contenido</p>",
    });
});

test("mirror is disabled by default and rejects a multi-recipient destination", async () => {
    let calls = 0;
    const fetchImpl = async () => { calls += 1; return { ok: true, status: 202 }; };
    assert.deepEqual(await sendTestMailCopy({
        kind: "default",
        message: { subject: "Prueba", text: "Contenido ficticio" },
        env: {},
        fetchImpl,
    }), { sent: false });
    assert.equal(calls, 0);
    await assert.rejects(sendTestMailCopy({
        kind: "default",
        message: { subject: "Prueba", text: "Contenido ficticio" },
        env: { ...env, MAIL_MIRROR_TO: "a@example.test,b@example.test" },
        fetchImpl,
    }), /mirror_recipient_invalid/);
    assert.equal(calls, 0);
    await assert.rejects(sendTestMailCopy({
        kind: "default",
        message: { subject: "Prueba" },
        env,
        fetchImpl,
    }), /mirror_message_incomplete/);
    assert.equal(calls, 0);
});

test("mirror failure does not affect the original delivery or log message data", async () => {
    let originalSent = false;
    let finishMirror;
    const warnings = [];
    const result = await wrapMailTransporter({
        async sendMail() {
            originalSent = true;
            return { messageId: "smtp-id" };
        },
    }, "sales", {
        envProvider: () => env,
        fetchImpl: () => new Promise((resolve) => { finishMirror = resolve; }),
        logger: { info() {}, warn(message) { warnings.push(message); } },
    }).sendMail({ subject: "private subject", text: "private body" });

    assert.equal(originalSent, true);
    assert.deepEqual(result, { messageId: "smtp-id" });
    assert.equal(warnings.length, 0);
    finishMirror({ ok: false, status: 503 });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(warnings, ["[mail-mirror] failed category=sales status=503"]);
});

test("mirror is attempted only after the original transport succeeds", async () => {
    let mirrorCalls = 0;
    const transporter = wrapMailTransporter({
        async sendMail() { throw new Error("original failure"); },
    }, "sales", {
        envProvider: () => env,
        fetchImpl: async () => { mirrorCalls += 1; return { ok: true, status: 202 }; },
        logger: { info() {}, warn() {} },
    });
    await assert.rejects(transporter.sendMail({ subject: "Prueba", text: "Contenido" }), /original failure/);
    assert.equal(mirrorCalls, 0);
});
