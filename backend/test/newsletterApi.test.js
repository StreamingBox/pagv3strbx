const test = require("node:test");
const assert = require("node:assert/strict");
const {
    getNewsletterMailConfig,
    getTestRecipient,
    sendNewsletterTestEmail,
} = require("../src/services/newsletterMail.service");

const apiEnv = {
    MAIL_API_TEST_MODE: "true",
    MAIL_API_KEY: "fake-test-key",
    SUPPORT_INBOX: "support@example.test",
};

test("Newsletter uses its API sender and a safe internal address before provider redirection", () => {
    const config = getNewsletterMailConfig(apiEnv);
    assert.equal(config.from, "Streaming Box Novedades <novedades@strbx.com.co>");
    assert.equal(getTestRecipient(apiEnv), "support@example.test");
});

test("newsletter test recipient must be one address", () => {
    assert.throws(() => getTestRecipient({ ...apiEnv, NEWSLETTER_TEST_TO: "a@example.test,b@example.test" }), /newsletter_test_recipient_invalid/);
    assert.equal(getTestRecipient({ ...apiEnv, SUPPORT_INBOX: "" }), "soporte@strbx.com.co");
});

test("newsletter test uses only the API and preserves the designed HTML", async () => {
    let request;
    const result = await sendNewsletterTestEmail({
        env: apiEnv,
        fetchImpl: async (url, options) => {
            request = { url, options };
            return {
                ok: true,
                status: 202,
                json: async () => ({ id: "7", status: "queued", mode: "test", to: "provider-test@example.test" }),
            };
        },
    });
    const payload = JSON.parse(request.options.body);
    assert.deepEqual(result, { ok: true });
    assert.equal(request.url, "https://email.strbx.com.co/api/v1/emails");
    assert.equal(payload.from, "novedades@strbx.com.co");
    assert.equal(payload.to, "support@example.test");
    assert.equal(payload.replyTo, "soporte@strbx.com.co");
    assert.match(payload.subject, /^\[PRUEBA\]/);
    assert.match(payload.html, /favicon\.svg/);
    assert.match(payload.html, /\+\$6\.000/);
});
