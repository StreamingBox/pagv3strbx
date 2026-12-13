const crypto = require("node:crypto");

function deriveTelegramWebhookSecret(token) {
    const value = String(token || "");
    if (!value) return "";
    return crypto.createHmac("sha256", value).update("strbx-telegram-webhook-v1").digest("hex");
}

function isTelegramWebhookSecretValid(expected, received) {
    const expectedBuffer = Buffer.from(String(expected || ""));
    const receivedBuffer = Buffer.from(String(received || ""));
    return expectedBuffer.length > 0
        && expectedBuffer.length === receivedBuffer.length
        && crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
}

function createTelegramUpdateDispatcher(dispatchUpdate, { maxRememberedUpdates = 4096 } = {}) {
    const processedUpdates = new Set();

    return async function dispatchTelegramUpdate(update) {
        const updateId = Number(update?.update_id);
        if (!Number.isSafeInteger(updateId) || updateId < 0) {
            throw new Error("Invalid Telegram update.");
        }
        if (processedUpdates.has(updateId)) return { duplicate: true };

        processedUpdates.add(updateId);
        try {
            await dispatchUpdate(update);
        } catch (error) {
            processedUpdates.delete(updateId);
            throw error;
        }

        if (processedUpdates.size > maxRememberedUpdates) {
            processedUpdates.delete(processedUpdates.values().next().value);
        }
        return { duplicate: false };
    };
}

module.exports = {
    createTelegramUpdateDispatcher,
    deriveTelegramWebhookSecret,
    isTelegramWebhookSecretValid,
};
