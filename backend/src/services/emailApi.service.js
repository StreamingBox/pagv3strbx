const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");

const API_URL = "https://email.strbx.com.co/api/v1/emails";
const MAX_BODY_BYTES = 32 * 1024;
const API_SENDERS = Object.freeze({
    default: "restablecimiento@strbx.com.co",
    sales: "ventas@strbx.com.co",
    topup: "recargas@strbx.com.co",
    stock: "stock@strbx.com.co",
    support: "soporte@strbx.com.co",
    newsletter: "novedades@strbx.com.co",
});
const REPLY_TO = "soporte@strbx.com.co";
const FROM_NAMES = Object.freeze({
    default: "Streaming Box",
    sales: "Streaming Box Ventas",
    topup: "Streaming Box Recargas",
    stock: "Streaming Box Stock",
    support: "Streaming Box Soporte",
    newsletter: "Streaming Box Novedades",
});

function getApiConfig(env = process.env) {
    const mode = String(env.MAIL_API_MODE || "").trim().toLowerCase();
    if (mode !== "production") {
        throw new Error("mail_api_production_mode_required");
    }

    const apiKey = String(env.MAIL_API_KEY || "").trim();
    if (!apiKey) throw new Error("mail_api_key_missing");
    return { apiKey };
}

function getFromName(message, kind) {
    const sender = Array.isArray(message?.from) ? message.from[0] : message?.from;
    if (sender && typeof sender === "object") {
        return String(sender.name || FROM_NAMES[kind] || "Streaming Box").trim();
    }
    if (typeof sender === "string") {
        const match = sender.trim().match(/^(?:"([^"]+)"|([^<]+))\s*<[^>]+>$/);
        if (match) return String(match[1] || match[2] || "").trim();
    }
    return FROM_NAMES[kind] || "Streaming Box";
}

async function embedInlineAttachments(message) {
    let html = typeof message?.html === "string" ? message.html : "";
    for (const attachment of Array.isArray(message?.attachments) ? message.attachments : []) {
        const cid = String(attachment?.cid || "").trim();
        const mime = String(attachment?.contentType || attachment?.content_type || "").trim().toLowerCase();
        if (!cid || attachment?.contentDisposition !== "inline" || !/^image\/(?:jpeg|png|webp)$/.test(mime)) {
            throw new Error("mail_api_attachment_unsupported");
        }

        const bytes = attachment.content !== undefined
            ? Buffer.from(attachment.content)
            : attachment.path
                ? await fs.readFile(attachment.path)
                : null;
        if (!bytes?.length) throw new Error("mail_api_attachment_unavailable");

        const cidReference = `cid:${cid}`;
        if (!html.includes(cidReference)) throw new Error("mail_api_attachment_reference_missing");
        html = html.replaceAll(cidReference, `data:${mime};base64,${bytes.toString("base64")}`);
    }
    return html;
}

function makeIdempotencyKey(kind, eventId) {
    const stableId = String(eventId || randomUUID());
    const hash = createHash("sha256").update(`${kind}:${stableId}`).digest("hex");
    return `mail-api-${hash}`;
}

async function sendEmailViaApi({ kind, message, eventId, env = process.env, fetchImpl = globalThis.fetch }) {
    const config = getApiConfig(env);
    const from = API_SENDERS[kind];
    const to = String(message?.to || "").trim();
    const subject = typeof message?.subject === "string" ? message.subject : "";
    const text = typeof message?.text === "string" ? message.text : "";
    const html = await embedInlineAttachments(message || {});
    if (!from || !subject || !/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(to) || (!text && !html)) {
        throw new Error("mail_api_message_incomplete");
    }
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES || Buffer.byteLength(html, "utf8") > MAX_BODY_BYTES) {
        throw new Error("mail_api_body_exceeds_32kb");
    }

    const payload = {
        from,
        fromName: getFromName(message, kind),
        to,
        replyTo: REPLY_TO,
        subject,
        ...(text ? { text } : {}),
        ...(html ? { html } : {}),
    };
    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
        throw new Error("mail_api_body_exceeds_32kb");
    }
    const idempotencyKey = makeIdempotencyKey(kind, eventId || message.eventId);
    const response = await fetchImpl(API_URL, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${config.apiKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
        },
        body,
        signal: AbortSignal.timeout(10000),
    });

    if (!response?.ok) {
        const error = new Error("mail_api_rejected");
        error.status = Number(response?.status) || 0;
        throw error;
    }

    let apiResult;
    try {
        apiResult = await response.json();
    } catch {
        throw new Error("mail_api_invalid_response");
    }

    const apiMode = String(apiResult?.mode || "").trim().toLowerCase();
    if (apiMode && apiMode !== "production" && apiMode !== "live") {
        throw new Error("mail_api_mode_unconfirmed");
    }
    const responseTo = String(apiResult?.to || "").trim().toLowerCase();
    if (responseTo && responseTo !== to.toLowerCase()) {
        throw new Error("mail_api_recipient_mismatch");
    }
    const providerStatus = String(apiResult?.status || "unknown").toLowerCase();
    if (providerStatus === "failed") throw new Error("mail_api_delivery_failed");

    return {
        sent: true,
        mode: "production",
        to,
        id: String(apiResult?.id || ""),
        providerStatus,
        acceptedByMx: typeof apiResult?.accepted_by_mx === "boolean" ? apiResult.accepted_by_mx : null,
        idempotencyKey,
    };
}

module.exports = { API_SENDERS, REPLY_TO, getApiConfig, sendEmailViaApi };
