const assert = require("node:assert/strict");
const test = require("node:test");
const {
    notifySupportTicketAutoReplaced,
    __testing: { buildSupportAutoReplacementMessage },
} = require("../src/services/telegramBot");

test("Telegram auto-replacement notice includes traceability and delivered credentials", () => {
    const message = buildSupportAutoReplacementMessage({
        ticketCode: "SOP-TEST-73",
        orderCode: "ORD-TEST-73",
        subscriptionId: 473,
        platformName: "Netflix",
        userName: "Cliente de prueba",
        userEmail: "cliente@example.test",
        oldAccountId: 106,
        newAccountId: 207,
        accountEmail: "nueva@example.test",
        profileNumber: 3,
        resolutionMessage: "Correo: nueva@example.test\nContraseña: clave-de-prueba\nPin: 1234",
    }, "anterior@example.test");

    assert.match(message, /Reemplazo automático realizado/);
    assert.match(message, /SOP-TEST-73/);
    assert.match(message, /ORD-TEST-73/);
    assert.match(message, /Cuenta anterior: anterior@example\.test/);
    assert.match(message, /Cuenta nueva: nueva@example\.test \(#207\)/);
    assert.match(message, /Perfil: 3/);
    assert.match(message, /clave-de-prueba/);
    assert.match(message, /Pin: 1234/);
    assert.match(message, /\/admin\/support/);
});

test("auto replacement Telegram delivery fails so the outbox can retry when nobody receives it", async () => {
    await assert.rejects(
        notifySupportTicketAutoReplaced({ id: 73 }),
        (error) => error.code === "TELEGRAM_SUPPORT_REPLACEMENT_DELIVERY_FAILED",
    );
});
