const { createHash, randomUUID } = require("node:crypto");

const API_URL = "https://email.strbx.com.co/api/v1/emails";
const MIRROR_SENDERS = Object.freeze({
    default: "restablecimiento@email.postewe.com",
    sales: "ventas@email.postewe.com",
    topup: "recargas@email.postewe.com",
    stock: "stock@email.postewe.com",
    support: "soporte@email.postewe.com",
    newsletter: "novedades@email.postewe.com",
});

function getMirrorConfig(env) {
    if (String(env.MAIL_MIRROR_ENABLED || "").trim().toLowerCase() !== "true") return null;

    const apiKey = String(env.MAIL_MIRROR_API_KEY || "").trim();
    const to = String(env.MAIL_MIRROR_TO || "").trim();
    if (!apiKey) throw new Error("mirror_key_missing");
    if (!/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(to)) {
        throw new Error("mirror_recipient_invalid");
    }
    return { apiKey, to };
}

function makeIdempotencyKey(kind, messageId) {
    const eventId = String(messageId || randomUUID());
    const hash = createHash("sha256").update(`${kind}:${eventId}`).digest("hex");
    return `mail-mirror-${hash}`;
}

function getFromName(from) {
    const sender = Array.isArray(from) ? from[0] : from;
    if (sender && typeof sender === "object") return String(sender.name || "").trim();
    if (typeof sender !== "string") return "";

    const match = sender.trim().match(/^(?:"([^"]+)"|([^<]+))\s*<[^>]+>$/);
    return String(match?.[1] || match?.[2] || "").trim();
}

async function sendTestMailCopy({ kind, message, messageId, env = process.env, fetchImpl = globalThis.fetch }) {
    const config = getMirrorConfig(env);
    if (!config) return { sent: false };

    const from = MIRROR_SENDERS[kind];
    const subject = typeof message?.subject === "string" ? message.subject : "";
    const text = typeof message?.text === "string" ? message.text : "";
    const html = typeof message?.html === "string" ? message.html : "";
    if (!from || !subject || (!text && !html)) throw new Error("mirror_message_incomplete");

    const payload = { from, to: config.to, subject };
    const fromName = getFromName(message?.from);
    if (fromName) payload.fromName = fromName;
    if (text) payload.text = text;
    if (html) payload.html = html;

    const idempotencyKey = makeIdempotencyKey(kind, messageId);
    const response = await fetchImpl(API_URL, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${config.apiKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
    });

    if (!response?.ok) {
        const error = new Error("mirror_api_rejected");
        error.status = Number(response?.status) || 0;
        throw error;
    }
    return { sent: true, idempotencyKey };
}

function wrapMailTransporter(transporter, kind, { envProvider = () => process.env, fetchImpl = globalThis.fetch, logger = console } = {}) {
    return {
        async sendMail(message) {
            const result = await transporter.sendMail(message);
            void sendTestMailCopy({
                    kind,
                    message,
                    messageId: result?.messageId,
                    env: envProvider(),
                    fetchImpl,
                })
                .then((copy) => {
                    if (copy.sent) logger.info(`[mail-mirror] sent category=${kind} event=${copy.idempotencyKey}`);
                })
                .catch((error) => {
                    const status = Number(error?.status) || (error?.name === "TimeoutError" ? "timeout" : "error");
                    logger.warn(`[mail-mirror] failed category=${kind} status=${status}`);
                });
            return result;
        },
        close(...args) {
            return transporter.close?.(...args);
        },
    };
}

module.exports = { MIRROR_SENDERS, sendTestMailCopy, wrapMailTransporter };
