const assert = require("node:assert/strict");
const test = require("node:test");
const codeQueries = require("../src/services/codeQueries");
const gmailCodeService = require("../src/services/gmailCodeService");

let subscription;
let gmailCalls = 0;

codeQueries.getCodePlatformBySlug = async () => ({
    slug: "appletv",
    gmail_from: "apple.com",
    is_active: 1,
});
codeQueries.getSubscriptionWithAccount = async () => subscription;
codeQueries.getProviderForNetflixAccountEmail = async () => null;
codeQueries.countDeliveredByFingerprint = async () => 0;
codeQueries.countDisneyDeliveredForPurchase = async () => 0;
codeQueries.getLastCodeReset = async () => null;
gmailCodeService.fetchAppleTvCodeFromGmail = async () => {
    gmailCalls += 1;
    return { ok: true, code: "604218" };
};

const { requestCodeForOrder } = require("../src/services/codesService");

function expiredSubscription(status = "expired") {
    return {
        subscriptionId: 905,
        userId: 77,
        status,
        expires_at: "2000-01-01",
        userEmail: "buyer@example.test",
        platformSlug: "Apple TV",
        platformName: "Apple TV",
        platformAccountId: 89,
        accountEmail: "apple-account@example.test",
        accountPassword: "synthetic-test-password",
        accountPin: "",
    };
}

test("admin can inspect Apple TV codes for expired subscriptions", async () => {
    gmailCalls = 0;
    subscription = expiredSubscription();

    const result = await requestCodeForOrder({
        orderNumber: 905,
        platformSlug: "appletv",
        user: { id: 10, role: "admin" },
    });

    assert.equal(result.http, 200);
    assert.equal(result.body.code, "604218");
    assert.equal(gmailCalls, 1);
});

test("expired-subscription exception remains admin-only", async () => {
    gmailCalls = 0;
    subscription = expiredSubscription();

    const result = await requestCodeForOrder({
        orderNumber: 905,
        platformSlug: "appletv",
        user: { id: 77, role: "user" },
    });

    assert.equal(result.http, 400);
    assert.equal(result.body.status, "subscription_inactive");
    assert.equal(gmailCalls, 0);
});

test("admin exception does not bypass a suspension that is not an expiry", async () => {
    gmailCalls = 0;
    subscription = {
        ...expiredSubscription("suspended"),
        expires_at: "2099-12-31",
    };

    const result = await requestCodeForOrder({
        orderNumber: 905,
        platformSlug: "appletv",
        user: { id: 10, role: "admin" },
    });

    assert.equal(result.http, 400);
    assert.equal(result.body.status, "subscription_inactive");
    assert.equal(gmailCalls, 0);
});
