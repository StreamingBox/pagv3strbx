const axios = require("axios");
const cheerio = require("cheerio");

const USER_AGENT = "StreamingBox-CodeService/1.0 (+https://strbx.com.co)";
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const CODE_CONTEXT = /(?:code|codigo|c[oó]digo|pin|otp|clave|verification|verificaci[oó]n)/i;
const CODE_VALUE = /([0-9]+(?:(?:[ \t]+|[.-])[0-9]+)*)/g;
const EXPLICIT_CODE_CONTEXT = /(?:ingresa|introduce|enter|usa|use|utiliza)\s+(?:este|el|this|the)?\s*(?:c[oó]digo|code|pin)[^0-9]{0,120}([0-9]+(?:(?:[ \t]+|[.-])[0-9]+)*)/i;
const TEMPORARY_SUBJECT = /tu\s+c[oó]digo\s+de\s+acceso\s+temporal\s+de\s+netflix\b/i;

function safeText(value) {
    return String(value || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function absoluteUrl(value, baseUrl) {
    try {
        const resolved = new URL(String(value || ""), baseUrl);
        const base = new URL(baseUrl);
        if (resolved.origin !== base.origin) return null;
        return resolved.toString();
    } catch {
        return null;
    }
}

// Provider paths are configured relative to the provider base (usually /v1).
// A leading slash must not discard that base path, as URL() normally does.
function providerEndpoint(value, baseUrl) {
    const raw = String(value || "").trim();
    if (!raw) return null;
    if (/^https?:\/\//i.test(raw)) return absoluteUrl(raw, baseUrl);
    return absoluteUrl(raw.replace(/^\/+/, ""), `${String(baseUrl || "").replace(/\/+$/, "")}/`);
}

function updateCookies(jar, setCookie) {
    for (const rawCookie of Array.isArray(setCookie) ? setCookie : []) {
        const firstPart = String(rawCookie || "").split(";", 1)[0];
        const separator = firstPart.indexOf("=");
        if (separator <= 0) continue;
        jar.set(firstPart.slice(0, separator).trim(), firstPart.slice(separator + 1).trim());
    }
}

function serializeCookies(jar) {
    return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

function formFields($, form) {
    const fields = {};
    $(form).find("input, select, textarea").each((_, input) => {
        const name = String($(input).attr("name") || "").trim();
        if (!name || $(input).is(":disabled") || $(input).attr("type") === "file") return;
        const type = String($(input).attr("type") || "").toLowerCase();
        if (["submit", "button", "reset"].includes(type)) return;
        if (["checkbox", "radio"].includes(type) && !$(input).is(":checked")) return;
        fields[name] = $(input).attr("value") || $(input).text() || "";
    });
    return fields;
}

function inputName($, form, pattern) {
    let found = "";
    $(form).find("input, textarea").each((_, input) => {
        if (found) return;
        const candidate = [$(input).attr("name"), $(input).attr("id"), $(input).attr("placeholder")]
            .filter(Boolean)
            .join(" ");
        if (pattern.test(candidate)) found = String($(input).attr("name") || "").trim();
    });
    return found;
}

function findLoginForm($) {
    let selected = null;
    $("form").each((_, form) => {
        if (selected) return;
        const password = inputName($, form, /password|clave|pass/i);
        const identity = inputName($, form, /phone|tel|celular|mobile|telefono|user|usuario|email|correo|login/i);
        if (password && identity) selected = { form, password, identity };
    });
    return selected;
}

function findSearchForm($) {
    let selected = null;
    $("form").each((_, form) => {
        if (selected) return;
        const email = inputName($, form, /email|e-mail|correo|mail|account|cuenta/i);
        if (email) selected = { form, email };
    });
    return selected;
}

function isProviderTimeout(error) {
    const code = String(error?.code || "").toUpperCase();
    return ["ECONNABORTED", "ETIMEDOUT", "ESOCKETTIMEDOUT"].includes(code)
        || /timeout|timed out/i.test(String(error?.message || ""));
}

function looksLikeLoginPage(html) {
    const $ = cheerio.load(String(html || ""));
    return Boolean(findLoginForm($));
}

function extractCodeFromText(text, allowUnlabeled = false, expectedLength = 0) {
    const value = String(text || "");
    let match;
    CODE_VALUE.lastIndex = 0;
    while ((match = CODE_VALUE.exec(value))) {
        const candidate = String(match[1] || "").replace(/[^0-9]/g, "");
        if (candidate.length < 4 || candidate.length > 8) continue;
        if (expectedLength && candidate.length !== expectedLength) continue;
        if (/^20[0-9]{2}$/.test(candidate) || candidate === "0000" || /^\d{8}$/.test(candidate)) continue;
        if (!allowUnlabeled && !CODE_CONTEXT.test(value.slice(Math.max(0, match.index - 100), match.index + match[0].length + 100))) continue;
        return candidate;
    }
    return "";
}

function extractNetflixApiCode(html, expectedLength) {
    if (expectedLength !== 4) return "";

    const $ = cheerio.load(String(html || ""));
    const text = safeText($("body").text() || $.text());
    const labelPattern = /c[oó]digo\s+netflix\s*\(\s*api\s*\)\s*[:：-]?/gi;
    let label;

    while ((label = labelPattern.exec(text))) {
        const tail = text.slice(label.index + label[0].length);
        const match = tail.match(/^\s*([0-9](?:[\s.-]*[0-9]){3,7})(?![\s.-]*[0-9])/);
        if (!match?.[1]) continue;

        const code = match[1].replace(/[^0-9]/g, "");
        if (code.length === 4 && code !== "0000") return code;
    }

    return "";
}

function extractExplicitCode(text, expectedLength = 0) {
    const match = safeText(text).match(EXPLICIT_CODE_CONTEXT);
    if (!match?.[1]) return "";
    const candidate = String(match[1]).replace(/[^0-9]/g, "");
    if (candidate.length < 4 || candidate.length > 8) return "";
    if (expectedLength && candidate.length !== expectedLength) return "";
    if (candidate === "0000" || /^\d{8}$/.test(candidate)) return "";
    return candidate;
}

function extractJeffProviderCode(html, { expectedLength = 0 } = {}) {
    const netflixApiCode = extractNetflixApiCode(html, expectedLength);
    if (netflixApiCode) return netflixApiCode;

    const $ = cheerio.load(String(html || ""));
    const prioritized = [];
    $("[id], [class], [aria-label], [data-code], [data-pin]").each((_, element) => {
        const marker = [
            $(element).attr("id"),
            $(element).attr("class"),
            $(element).attr("aria-label"),
            $(element).attr("data-code"),
            $(element).attr("data-pin"),
        ].filter(Boolean).join(" ");
        if (CODE_CONTEXT.test(marker)) {
            prioritized.push(safeText(
                $(element).text() ||
                $(element).attr("value") ||
                $(element).attr("data-code") ||
                $(element).attr("data-pin") ||
                $(element).attr("title") ||
                $(element).attr("aria-label")
            ));
        }
    });

    for (const text of prioritized) {
        const explicitCode = extractExplicitCode(text, expectedLength);
        if (explicitCode) return explicitCode;
        const code = extractCodeFromText(text, true, expectedLength);
        if (code) return code;
    }

    const bodyText = safeText($("body").text() || $.text());
    const explicitBodyCode = extractExplicitCode(bodyText, expectedLength);
    if (explicitBodyCode) return explicitBodyCode;
    return extractCodeFromText(bodyText, false, expectedLength);
}

function safeNetflixTemporaryUrl(value, baseUrl) {
    try {
        const url = new URL(String(value || "").trim(), baseUrl);
        const hostname = url.hostname.toLowerCase();
        const isNetflixHost = hostname === "netflix.com" || hostname === "www.netflix.com";
        const path = url.pathname.toLowerCase();
        if (
            url.protocol !== "https:"
            || !isNetflixHost
            || !(path === "/account/travel" || path.startsWith("/account/travel/"))
        ) {
            return "";
        }
        return url.toString();
    } catch {
        return "";
    }
}

function extractUrlCandidate(value) {
    const raw = String(value || "").trim().replace(/&amp;/gi, "&");
    if (!raw) return "";
    const match = raw.match(/(?:https?:\/\/|\/)[^\s'"<>`)]+/i);
    return match?.[0] || raw;
}

function extractElementUrl($, element, currentUrl) {
    const candidates = [
        $(element).attr("href"),
        $(element).attr("data-href"),
        $(element).attr("data-url"),
        $(element).attr("data-link"),
        $(element).attr("onclick"),
    ];

    for (const candidate of candidates) {
        const value = extractUrlCandidate(candidate);
        if (!value) continue;
        const absolute = absoluteUrl(value, currentUrl);
        if (absolute) return absolute;
    }

    return "";
}

function extractJeffTemporaryAction(html, currentUrl) {
    const $ = cheerio.load(String(html || ""));
    let selected = null;

    $("a[href], button, input[type='submit'], input[type='button'], [data-href], [data-url]").each((_, element) => {
        if (selected) return;
        const text = [
            $(element).text(),
            $(element).attr("value"),
            $(element).attr("aria-label"),
            $(element).attr("title"),
            $(element).attr("data-uia"),
        ].filter(Boolean).join(" ");

        const providerUrl = extractElementUrl($, element, currentUrl);
        const href = safeNetflixTemporaryUrl(providerUrl, currentUrl);
        if (!href) return;
        if (/obtener\s+c[oó]digo\b/i.test(text) || /\/account\/travel\/verify(?:\/|\?|$)/i.test(href)) {
            selected = { method: "GET", url: href };
        }
    });

    if (selected) return selected;

    const rawLinks = String(html || "").match(
        /https?:\/\/(?:www\.)?netflix\.com\/account\/travel\/verify[^\s'"<>)]*/gi
    ) || [];
    for (const rawLink of rawLinks) {
        const href = safeNetflixTemporaryUrl(extractUrlCandidate(rawLink), currentUrl);
        if (href) return { method: "GET", url: href };
    }

    return null;
}

function findJeffTemporaryMessageLinks(html, currentUrl) {
    const $ = cheerio.load(String(html || ""));
    const candidates = [];

    $("a[href], button, [data-href], [data-url], form[action]").each((index, element) => {
        const href = extractElementUrl($, element, currentUrl);
        if (!href) return;
        const label = safeText([
            $(element).text(),
            $(element).attr("aria-label"),
            $(element).attr("title"),
            $(element).attr("data-uia"),
            href,
        ].filter(Boolean).join(" "));
        if (/obtener\s+c[oó]digo\b/i.test(label)) return;

        let container = $(element).parent();
        let subjectContainer = null;
        for (let depth = 0; depth < 8 && container.length; depth += 1) {
            if (TEMPORARY_SUBJECT.test(safeText(container.text()))) {
                subjectContainer = container;
                break;
            }
            container = container.parent();
        }
        if (!subjectContainer && !/\/(?:email|message|correo)(?:\/|$)/i.test(href)) return;

        const preferred = /(ver|abrir|leer|mensaje|correo|email|view|read|eye)/i.test(label) ? 0 : 1;
        candidates.push({ method: "GET", url: href, index, preferred });
    });

    return candidates
        .sort((a, b) => a.preferred - b.preferred || a.index - b.index)
        .filter((candidate, index, list) => list.findIndex((item) => item.url === candidate.url) === index);
}

function extractJeffTemporaryCode(html) {
    const $ = cheerio.load(String(html || ""));
    const text = safeText($("body").text() || $.text());
    const isTemporaryCodePage = /(acceso\s+temporal|ver\s+netflix\s+en\s+tu\s+dispositivo|dispositivo\s+solicitante)/i.test(text);
    const isDirectProviderCodePage = /(?:copia|copiar)\s+(?:el\s+)?c[oó]digo\s+y\s+p[eé]galo\s+donde\s+te\s+lo\s+pida\s+la\s+plataforma/i.test(text);
    if (!isTemporaryCodePage && !isDirectProviderCodePage) return "";
    const code = extractJeffProviderCode(String(html || ""), { expectedLength: 4 });
    return /^\d{4}$/.test(code) ? code : "";
}

async function fetchNetflixTemporaryPage({ url, timeoutMs, referer }) {
    let currentUrl = safeNetflixTemporaryUrl(url, url);
    if (!currentUrl) throw new Error("El enlace temporal de Netflix no es válido.");

    for (let redirects = 0; redirects <= 5; redirects += 1) {
        let response;
        try {
            response = await axios.request({
                method: "GET",
                url: currentUrl,
                headers: {
                    "User-Agent": USER_AGENT,
                    Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "es-CO,es;q=0.9,en;q=0.7",
                    ...(referer ? { Referer: referer } : {}),
                },
                timeout: timeoutMs,
                maxRedirects: 0,
                validateStatus: (status) => status >= 200 && status < 400,
            });
        } catch (error) {
            const wrapped = new Error(isProviderTimeout(error)
                ? "El enlace temporal de Netflix tardó demasiado en responder."
                : "No fue posible abrir el enlace temporal de Netflix.");
            wrapped.code = isProviderTimeout(error) ? "provider_timeout" : "provider_unavailable";
            wrapped.causeCode = error?.code || null;
            throw wrapped;
        }

        if (!REDIRECT_STATUSES.has(response.status)) return { response, url: currentUrl };
        const nextUrl = safeNetflixTemporaryUrl(response.headers?.location, currentUrl);
        if (!nextUrl) throw new Error("Netflix devolvió una redirección no permitida.");
        currentUrl = nextUrl;
    }

    throw new Error("Netflix devolvió demasiadas redirecciones.");
}

async function requestWithCookies({ method, url, data, jar, timeoutMs, referer }) {
    let currentUrl = url;
    let currentMethod = method;
    let currentData = data;

    for (let redirects = 0; redirects <= 5; redirects += 1) {
        const headers = {
            "User-Agent": USER_AGENT,
            Accept: "text/html,application/xhtml+xml",
            "Accept-Language": "es-CO,es;q=0.9,en;q=0.7",
            ...(referer ? { Referer: referer } : {}),
        };
        const cookieHeader = serializeCookies(jar);
        if (cookieHeader) headers.Cookie = cookieHeader;
        if (currentMethod === "POST") headers["Content-Type"] = "application/x-www-form-urlencoded";

        let response;
        try {
            response = await axios.request({
                method: currentMethod,
                url: currentUrl,
                data: currentData,
                headers,
                timeout: timeoutMs,
                maxRedirects: 0,
                validateStatus: (status) => status >= 200 && status < 400,
            });
        } catch (error) {
            const timedOut = isProviderTimeout(error);
            const wrapped = new Error(timedOut
                ? "El proveedor no respondió a tiempo."
                : "No fue posible conectar con el proveedor.");
            wrapped.code = timedOut ? "provider_timeout" : "provider_unavailable";
            // Conservamos la causa técnica para el log interno sin incluir URL,
            // correo ni credenciales del proveedor en la respuesta pública.
            wrapped.causeCode = error?.code || null;
            throw wrapped;
        }

        updateCookies(jar, response.headers?.["set-cookie"]);
        if (!REDIRECT_STATUSES.has(response.status)) return { response, url: currentUrl };

        const nextUrl = absoluteUrl(response.headers?.location, currentUrl);
        if (!nextUrl) throw new Error("El proveedor devolvió una redirección no permitida.");
        currentUrl = nextUrl;
        if (![307, 308].includes(response.status)) {
            currentMethod = "GET";
            currentData = undefined;
        }
    }

    throw new Error("El proveedor devolvió demasiadas redirecciones.");
}

async function requestWithCookiesRetry(options, { attempts = 2, delayMs = 500 } = {}) {
    let lastError;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        try {
            return await requestWithCookies(options);
        } catch (error) {
            lastError = error;
            if (error?.code !== "provider_timeout" || attempt >= attempts) throw error;
            await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
    }

    throw lastError;
}

function providerError(status, message) {
    return { ok: false, status, message };
}

async function fetchCodeFromJeffProvider({ email, config, action = "code" }) {
    if (!config?.enabled) return providerError("provider_config_error", "El proveedor externo no está configurado para esta plataforma.");

    const loginUrl = providerEndpoint(config.loginPath, config.baseUrl);
    const inboxUrl = providerEndpoint(config.inboxPath, config.baseUrl);
    if (!loginUrl || !inboxUrl) return providerError("provider_config_error", "La configuración del proveedor externo no es válida.");

    const jar = new Map();
    let stage = "login_page";
    try {
        const loginPage = await requestWithCookies({ method: "GET", url: loginUrl, jar, timeoutMs: config.timeoutMs });
        const $login = cheerio.load(String(loginPage.response.data || ""));
        const loginForm = findLoginForm($login);
        if (!loginForm) return providerError("provider_layout_changed", "No se encontró el formulario de acceso del proveedor.");

        const loginAction = absoluteUrl($login(loginForm.form).attr("action") || loginUrl, loginUrl);
        if (!loginAction) return providerError("provider_layout_changed", "El formulario de acceso del proveedor cambió.");
        const values = formFields($login, loginForm.form);
        values[loginForm.identity] = config.username;
        values[loginForm.password] = config.password;
        stage = "login_submit";
        const loggedIn = await requestWithCookies({
            method: "POST",
            url: loginAction,
            data: new URLSearchParams(values).toString(),
            jar,
            timeoutMs: config.timeoutMs,
            referer: loginUrl,
        });
        if (looksLikeLoginPage(loggedIn.response.data)) return providerError("provider_auth_error", "El proveedor rechazó la autenticación.");

        stage = "inbox_page";
        const inbox = await requestWithCookies({ method: "GET", url: inboxUrl, jar, timeoutMs: config.timeoutMs, referer: loggedIn.url });
        const $inbox = cheerio.load(String(inbox.response.data || ""));
        if (looksLikeLoginPage(inbox.response.data)) return providerError("provider_auth_error", "La sesión del proveedor no quedó activa.");

        const searchForm = findSearchForm($inbox);
        let result = inbox;
        if (searchForm) {
            const actionUrl = absoluteUrl($inbox(searchForm.form).attr("action") || inboxUrl, inboxUrl);
            if (!actionUrl) return providerError("provider_layout_changed", "El formulario de búsqueda del proveedor cambió.");
            const values = formFields($inbox, searchForm.form);
            values[searchForm.email] = String(email || "").trim();
            const method = String($inbox(searchForm.form).attr("method") || "GET").toUpperCase();
            stage = "email_search";
            if (method === "GET") {
                const query = new URLSearchParams(values).toString();
                result = await requestWithCookiesRetry({
                    method: "GET",
                    url: `${actionUrl}${actionUrl.includes("?") ? "&" : "?"}${query}`,
                    jar,
                    timeoutMs: config.timeoutMs,
                    referer: inbox.url,
                });
            } else {
                result = await requestWithCookiesRetry({
                    method: "POST",
                    url: actionUrl,
                    data: new URLSearchParams(values).toString(),
                    jar,
                    timeoutMs: config.timeoutMs,
                    referer: inbox.url,
                });
            }
        } else if (config.searchPath) {
            const searchUrl = providerEndpoint(config.searchPath, config.baseUrl);
            if (!searchUrl) return providerError("provider_config_error", "La ruta de búsqueda del proveedor no es válida.");
            const separator = searchUrl.includes("?") ? "&" : "?";
            stage = "email_search";
            result = await requestWithCookies({
                method: "GET",
                url: `${searchUrl}${separator}${encodeURIComponent(config.searchField)}=${encodeURIComponent(String(email || "").trim())}`,
                jar,
                timeoutMs: config.timeoutMs,
                referer: inbox.url,
            });
        } else {
            return providerError("provider_layout_changed", "No se encontró el buscador de correos del proveedor.");
        }

        const normalizedAction = String(action || "code").trim().toLowerCase();
        if (normalizedAction === "temporary") {
            const resultUrl = result.url || inbox.url || inboxUrl;
            const directAction = extractJeffTemporaryAction(result.response.data, resultUrl);
            const messageLinks = directAction ? [] : findJeffTemporaryMessageLinks(result.response.data, resultUrl);
            const candidates = directAction ? [{ method: "GET", url: directAction.url }] : messageLinks;

            if (!candidates.length) {
                // The new provider inbox can itself render the final code page.
                const directCode = extractJeffTemporaryCode(result.response.data);
                if (directCode) return { ok: true, type: "code", code: directCode, source: "jeff_provider" };
                return providerError("provider_code_not_found", "No se encontró el correo temporal reciente para ese correo.");
            }

            for (const candidate of candidates) {
                let temporaryAction = directAction;
                let messageUrl = resultUrl;
                if (!temporaryAction) {
                    stage = "temporary_message_page";
                    const message = await requestWithCookies({
                        method: candidate.method,
                        url: candidate.url,
                        jar,
                        timeoutMs: config.timeoutMs,
                        referer: resultUrl,
                    });
                    messageUrl = message.url || candidate.url;
                    temporaryAction = extractJeffTemporaryAction(message.response.data, messageUrl);
                }
                if (!temporaryAction) continue;

                stage = "temporary_code_page";
                const codePage = await fetchNetflixTemporaryPage({
                    url: temporaryAction.url,
                    timeoutMs: config.timeoutMs,
                    referer: messageUrl,
                });
                const code = extractJeffTemporaryCode(codePage.response.data);
                if (code) return { ok: true, type: "code", code, source: "jeff_provider" };
            }

            return providerError("provider_code_not_found", "No se encontró el código temporal de 4 dígitos.");
        }

        const expectedLength = normalizedAction === "code" && String(config.slug || "").toLowerCase() === "netflix"
            ? 4
            : 0;
        const code = extractJeffProviderCode(result.response.data, { expectedLength });
        if (!code) return providerError("provider_code_not_found", "No se encontró un código reciente para ese correo en el proveedor.");
        return { ok: true, type: "code", code, source: "jeff_provider" };
    } catch (error) {
        console.warn("[jeffProvider] request failed", {
            stage,
            code: error?.code || "unknown",
            causeCode: error?.causeCode || null,
        });
        if (error?.code === "provider_timeout") return providerError("provider_timeout", "La consulta al proveedor tardó demasiado. Intenta nuevamente.");
        if (/redirecci[oó]n no permitida|demasiadas redirecciones/i.test(error?.message || "")) {
            return providerError("provider_layout_changed", "El flujo de navegación del proveedor cambió.");
        }
        return providerError("provider_unavailable", "No fue posible consultar el buzón del proveedor.");
    }
}

module.exports = {
    extractJeffProviderCode,
    fetchCodeFromJeffProvider,
    __test: {
        extractJeffTemporaryAction,
        extractJeffTemporaryCode,
        extractNetflixApiCode,
        findJeffTemporaryMessageLinks,
        safeNetflixTemporaryUrl,
    },
};
