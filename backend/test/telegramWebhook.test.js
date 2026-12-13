const test = require("node:test");
const assert = require("node:assert/strict");
const {
    createTelegramUpdateDispatcher,
    deriveTelegramWebhookSecret,
    isTelegramWebhookSecretValid,
} = require("../src/services/telegramWebhook");

test("el secreto webhook se deriva del token y no acepta valores distintos", () => {
    const secret = deriveTelegramWebhookSecret("synthetic-telegram-token");
    assert.match(secret, /^[a-f0-9]{64}$/);
    assert.equal(isTelegramWebhookSecretValid(secret, secret), true);
    assert.equal(isTelegramWebhookSecretValid(secret, `${secret}x`), false);
    assert.equal(isTelegramWebhookSecretValid(secret, ""), false);
    assert.equal(deriveTelegramWebhookSecret(""), "");
});

test("un webhook repetido no procesa dos veces el mismo update", async () => {
    const processed = [];
    const dispatch = createTelegramUpdateDispatcher(async (update) => processed.push(update.update_id));

    assert.deepEqual(await dispatch({ update_id: 42 }), { duplicate: false });
    assert.deepEqual(await dispatch({ update_id: 42 }), { duplicate: true });
    assert.deepEqual(processed, [42]);
});

test("un update fallido puede reintentarse y los IDs inválidos se rechazan", async () => {
    let attempts = 0;
    const dispatch = createTelegramUpdateDispatcher(async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("synthetic failure");
    });

    await assert.rejects(dispatch({ update_id: 7 }), /synthetic failure/);
    assert.deepEqual(await dispatch({ update_id: 7 }), { duplicate: false });
    assert.equal(attempts, 2);
    await assert.rejects(dispatch({ update_id: "not-an-id" }), /Invalid Telegram update/);
});
