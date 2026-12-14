const test = require("node:test");
const assert = require("node:assert/strict");
const { deliveryReview } = require("../src/services/deliveryReview");

test("review applies only to the disputed assignment and operation", async () => {
    const inspect = async file => {
        if (!file.endsWith("netflix-temporary-12-34.hold")) {
            throw Object.assign(new Error(), { code: "ENOENT" });
        }
    };
    const blocked = await deliveryReview("012", 34, "netflix", "temporary", inspect);
    assert.equal(blocked.http, 409);
    assert.equal(blocked.body.ok, false);
    assert.equal(blocked.body.code, undefined);
    assert.equal(await deliveryReview(12, 35, "netflix", "temporary", inspect), null);
    assert.equal(await deliveryReview(13, 34, "netflix", "temporary", inspect), null);
    assert.equal(await deliveryReview(12, 34, "netflix", "approve", inspect), null);
    assert.equal(await deliveryReview(12, 34, "other", "temporary", inspect), null);
});

test("unreadable review state blocks disclosure", async () => {
    const result = await deliveryReview(12, 34, "netflix", "temporary", async () => {
        throw Object.assign(new Error(), { code: "EACCES" });
    });
    assert.equal(result.body.status, "blocked");
});
