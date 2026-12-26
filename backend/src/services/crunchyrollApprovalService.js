const axios = require("axios");
const { simpleParser } = require("mailparser");
const cheerio = require("cheerio");
const {
    getImapConfig,
    safeToDate,
    connectImapWithTlsFallback,
} = require("../utils/imapConfig");

const MAX_EMAIL_AGE_MINUTES = 120;
const MAX_REDIRECTS = 5;

function isCrunchyrollHost(hostname) {
    const host = String(hostname || "").toLowerCase();
    return host === "crunchyroll.com" || host.endsWith(".crunchyroll.com");
}

function getSafeCrunchyrollUrl(rawUrl, baseUrl) {
    try {
        const url = new URL(String(rawUrl || "").trim(), baseUrl);
        if (url.protocol !== "https:" || !isCrunchyrollHost(url.hostname)
            || (url.port && url.port !== "443") || url.username || url.password) return "";
        return url.toString();
    } catch {
        return "";
    }
}

function isCrunchyrollSender(addresses) {
    return (addresses || []).some((entry) => {
        const address = String(entry?.address || "").trim().toLowerCase();
        const domain = address.split("@").pop();
        return Boolean(address.includes("@") && isCrunchyrollHost(domain));
    });
}

function isCrunchyrollAuthenticatedEmail(headers) {
    let value = "";
    try {
        value = JSON.stringify(headers?.get?.("authentication-results") || headers?.["authentication-results"] || "").toLowerCase();
    } catch {
        return false;
    }
    return /dmarc=pass[^;\r\n]*header\.from=(?:[a-z0-9-]+\.)*crunchyroll\.com\b/.test(value);
}

function isCrunchyrollSignInSubject(subject) {
    const value = String(subject || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    return value.includes("crunchyroll") && /sign.?in|login|inicio de sesion/.test(value);
}

function headerAddresses(value) {
    return String(Array.isArray(value) ? value.join(" ") : value || "")
        .match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
}

function findCrunchyrollConfirmationLink(parsed) {
    const baseUrl = "https://www.crunchyroll.com/";
    const $ = cheerio.load(typeof parsed?.html === "string" ? parsed.html : "");
    const labels = ["esto fui yo", "this was me"];
    for (const element of $("a, button, input[type='submit']").toArray()) {
        const $element = $(element);
        const text = [
            $element.text(), $element.attr("value"), $element.attr("aria-label"), $element.attr("title"),
        ].join(" ").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
        if (labels.some((label) => text === label || text.includes(`${label} `))) {
            const href = $element.attr("href") || $element.attr("formaction");
            const safeUrl = getSafeCrunchyrollUrl(href, baseUrl);
            if (safeUrl) return safeUrl;
        }
    }

    const text = String(parsed?.text || "");
    const textLink = text.match(/(?:esto fui yo|this was me)\s*\[?(https:\/\/[^\s\])>]+)/i)?.[1];
    return getSafeCrunchyrollUrl(textLink, baseUrl);
}

async function clickCrunchyrollConfirmation(url, request = axios) {
    let currentUrl = getSafeCrunchyrollUrl(url);
    if (!currentUrl) return { ok: false, status: "unsafe_approval_url" };

    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
        let response;
        try {
            response = await request.get(currentUrl, {
                maxRedirects: 0,
                timeout: 10000,
                maxContentLength: 1024 * 1024,
                responseType: "text",
                validateStatus: () => true,
                headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
            });
        } catch {
            return { ok: false, status: "approval_request_failed" };
        }

        if ([301, 302, 303, 307, 308].includes(Number(response.status))) {
            if (redirectCount === MAX_REDIRECTS) return { ok: false, status: "approval_redirect_limit" };
            currentUrl = getSafeCrunchyrollUrl(response.headers?.location, currentUrl);
            if (!currentUrl) return { ok: false, status: "unsafe_approval_redirect" };
            continue;
        }

        if (Number(response.status) < 200 || Number(response.status) >= 300) {
            return { ok: false, status: "approval_not_confirmed" };
        }
        return { ok: true };
    }
    return { ok: false, status: "approval_redirect_limit" };
}

async function fetchCrunchyrollApprovalFromGmail({ toEmail, dependencies = {} }) {
    const targetEmail = String(toEmail || "").trim().toLowerCase();
    if (!targetEmail) return { ok: false, status: "no_account", message: "Este pedido no tiene un correo asignado." };

    const config = (dependencies.getImapConfig || getImapConfig)();
    if (!config) return { ok: false, status: "config_error", message: "Falta la configuración del buzón de códigos." };

    let conn;
    try {
        conn = await (dependencies.connect || connectImapWithTlsFallback)(config, "crunchyrollApprovalService");
        await conn.openBox("INBOX");
        const since = new Date(Date.now() - MAX_EMAIL_AGE_MINUTES * 60 * 1000);
        const options = { bodies: ["HEADER.FIELDS (FROM TO SUBJECT DATE)"], markSeen: false };
        let messages = await conn.search([["SINCE", since], ["TO", targetEmail]], options);
        if (!messages?.length) messages = await conn.search([["SINCE", since]], options);
        messages = [...(messages || [])].sort((a, b) =>
            (safeToDate(b?.attributes?.date)?.getTime() || 0) - (safeToDate(a?.attributes?.date)?.getTime() || 0));

        for (const message of messages.slice(0, 50)) {
            const messageDate = safeToDate(message?.attributes?.date);
            if (!messageDate || messageDate.getTime() > Date.now()
                || Date.now() - messageDate.getTime() > MAX_EMAIL_AGE_MINUTES * 60 * 1000) continue;
            const header = message?.parts?.find((part) => String(part.which || "").includes("HEADER"))?.body || {};
            if (!isCrunchyrollSender(headerAddresses(header.from).map((address) => ({ address })))
                || !headerAddresses(header.to).some((address) => address.toLowerCase() === targetEmail)
                || !isCrunchyrollSignInSubject(header.subject)) continue;
            const raw = (await conn.search([["UID", message.attributes.uid]], { bodies: [""], markSeen: false }))
                ?.[0]?.parts?.find((part) => part.which === "")?.body;
            if (!raw) continue;
            const parsed = await (dependencies.parse || simpleParser)(raw);
            const recipients = [parsed?.to].flat().flatMap((to) => to?.value || [])
                .map((entry) => String(entry.address || "").trim().toLowerCase());
            if (!isCrunchyrollSender(parsed?.from?.value) || !isCrunchyrollAuthenticatedEmail(parsed?.headers)
                || !recipients.includes(targetEmail)
                || !isCrunchyrollSignInSubject(parsed?.subject)) continue;

            const approvalUrl = findCrunchyrollConfirmationLink(parsed);
            if (!approvalUrl) return { ok: false, status: "approval_link_not_found", message: "El correo de Crunchyroll no contiene un enlace seguro de confirmación reconocible." };
            const result = await clickCrunchyrollConfirmation(approvalUrl, dependencies.http || axios);
            if (!result.ok) return { ok: false, ...result, message: "No se pudo confirmar el ingreso con Crunchyroll." };
            return { ok: true, type: "approval", emailDate: messageDate };
        }

        return {
            ok: false,
            status: "crunchyroll_approval_not_found",
            message: `No se encontró un correo reciente de confirmación de Crunchyroll para esta cuenta (últimos ${MAX_EMAIL_AGE_MINUTES} minutos).`,
        };
    } catch (error) {
        console.error("[crunchyrollApprovalService] error", { code: error?.code || null });
        return { ok: false, status: "approval_mailbox_error", message: "No se pudo revisar el buzón de Crunchyroll. Intenta nuevamente." };
    } finally {
        if (conn) {
            try { await conn.end(); } catch { }
        }
    }
}

module.exports = {
    fetchCrunchyrollApprovalFromGmail,
    __test: {
        getSafeCrunchyrollUrl,
        isCrunchyrollSender,
        isCrunchyrollAuthenticatedEmail,
        isCrunchyrollSignInSubject,
        findCrunchyrollConfirmationLink,
        clickCrunchyrollConfirmation,
    },
};
