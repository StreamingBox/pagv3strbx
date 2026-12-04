const test = require("node:test");
const assert = require("node:assert/strict");
test("referral invitation email uses the API test mailbox and escapes inviter content", async () => {
    const envKeys = ["MAIL_API_TEST_MODE", "MAIL_API_KEY", "MAIL_MIRROR_ENABLED", "MAIL_MIRROR_API_KEY"];
    const previous = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    const originalFetch = globalThis.fetch;
    let request;
    Object.assign(process.env, {
        MAIL_API_TEST_MODE: "true", MAIL_API_KEY: "synthetic-test-key",
    });
    globalThis.fetch = async (url, options) => {
        request = { url, options };
        return {
            ok: true,
            status: 202,
            json: async () => ({ id: "test-id", status: "queued", mode: "test", to: "provider-test@example.test" }),
        };
    };
    try {
        const { sendReferralInvitationEmail } = require("../src/services/mailService");
        const result = await sendReferralInvitationEmail({
            to: "invitee@example.test", inviterName: "<img src=x onerror=alert(1)>",
            inviteUrl: "https://strbx.com.co/register#invite=" + "a".repeat(64),
            campaign: { rewardAmount: 10000, minimumTopup: 50000, attributionDays: 30 },
            expiresAt: new Date("2026-11-02T12:00:00Z"),
        });
        assert.deepEqual(result, { ok: true, delivery: "email" });
        const payload = JSON.parse(request.options.body);
        assert.equal(request.url, "https://email.strbx.com.co/api/v1/emails");
        assert.equal(payload.to, "invitee@example.test");
        assert.equal(payload.from, "restablecimiento@strbx.com.co");
        assert.match(payload.text, /COP/);
        assert.match(payload.text, /50\.000/);
        assert.match(payload.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
        assert.doesNotMatch(payload.html, /<img src=x onerror=/);
        assert.match(payload.html, /#invite=[a-f0-9]{64}/);
    } finally {
        globalThis.fetch = originalFetch;
        for (const key of envKeys) {
            if (previous[key] === undefined) delete process.env[key];
            else process.env[key] = previous[key];
        }
    }
});
