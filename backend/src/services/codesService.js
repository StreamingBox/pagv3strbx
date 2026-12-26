// BACKEND: pagv2strbx/src/services/codesService.js

const { fetchCodeFromGmail, fetchDisneyCodeFromGmail, fetchAppleTvCodeFromGmail } = require("./gmailCodeService");
const { fetchCrunchyrollApprovalFromGmail } = require("./crunchyrollApprovalService");
const { fetchNetflixFlow } = require("./netflixFlowService");
const { credFingerprint } = require("../utils/credFingerprint");
const {
    getCodePlatformBySlug,
    getSubscriptionWithAccount,
    getProviderForNetflixAccountEmail,
    countDeliveredByFingerprint,
    countDisneyDeliveredForPurchase,
    getLastCodeReset,
} = require("./codeQueries");
const { reserveCodeRequest } = require("./codeRequestReservation.service");
const {
    STRBX_PROVIDER,
    JEFF_PREMIUM_PROVIDER,
    STORETOOLS_PROVIDER,
    LIVEONIX_PROVIDER,
    getJeffProviderConfigForProvider,
    normalizeCodeProvider,
} = require("../config/jeffProvider");
const { fetchCodeFromJeffProvider } = require("./jeffProviderCodeService");
const { getStoretoolsProviderConfigForProvider } = require("../config/storetoolsProvider");
const { fetchCodeFromStoretoolsProvider } = require("./storetoolsProviderCodeService");
const { getLiveonixProviderConfigForProvider } = require("../config/liveonixProvider");
const { fetchCodeFromLiveonixProvider } = require("./liveonixProviderCodeService");

const { toCodeSlug } = require("../utils/platformSlugMap");
const { isStoredDateOnlyExpired } = require("../utils/date");
const {
    checkDisneyPurchaseWindow,
    DISNEY_CODE_WINDOW_MINUTES,
    isDisneyPurchaseWindowExemptAdmin,
} = require("./disneyCodePolicy");

const CHATGPT_CODE_REGEX = "(?:Tu\\s+c[o\\u00f3]digo\\s+de\\s+ChatGPT\\s+es|Your\\s+ChatGPT\\s+code\\s+is|Introduce\\s+este\\s+c[o\\u00f3]digo\\s+de\\s+verificaci[o\\u00f3]n\\s+temporal\\s+para\\s+continuar:?|Enter\\s+this\\s+temporary\\s+verification\\s+code\\s+to\\s+continue:?|c[o\\u00f3]digo\\s+de\\s+verificaci[o\\u00f3]n(?:\\s+temporal)?)[^0-9]{0,120}([0-9]{6})";

function isValidAccessCode(value, { expectedLength = 0 } = {}) {
    const code = String(value || "").replace(/\D/g, "");
    if (expectedLength) return new RegExp(`^\\d{${expectedLength}}$`).test(code) && code !== "0000";
    return /^\d{4,8}$/.test(code) && code !== "0000";
}

function normalizeSlug(slug) {
    return String(slug || "").trim().toLowerCase();
}

function resolveNetflixAccountCodeProvider({ listedProviderName, inventoryProvider } = {}) {
    const listedProvider = String(listedProviderName || "").trim();
    return listedProvider
        ? normalizeCodeProvider(listedProvider)
        : normalizeCodeProvider(inventoryProvider);
}

function pickPlatformIdentityFromSub(sub) {
    const raw =
        sub?.platformSlug ||
        sub?.platform_slug ||
        sub?.platformName ||
        sub?.platform_name ||
        sub?.name ||
        "";

    return String(raw || "");
}

function normalizePolicyKey(raw) {
    return String(raw || "")
        .toLowerCase()
        .trim()
        .replace(/\s+/g, " ")
        .replace(/[^a-z0-9 ]/g, "");
}

function resolvePolicyPlatform({ requestPlatformSlug, subPlatformIdentity }) {
    const requestKey = normalizePolicyKey(requestPlatformSlug);
    const subKey = normalizePolicyKey(subPlatformIdentity);
    const combined = `${requestKey} ${subKey}`.trim();

    if (combined.includes("chatgpt business") || combined.includes("chatgptbusiness")) {
        return "chatgpt-business";
    }
    if (combined.includes("chatgpt") || combined.includes("chat gpt")) {
        return "chatgpt";
    }
    if (combined.includes("spotify")) {
        return "spotify";
    }
    if (combined.includes("prime")) {
        return "prime";
    }
    if (combined.includes("netflix")) {
        return "netflix";
    }
    if (combined.includes("disney")) {
        return "disney";
    }

    return toCodeSlug(requestPlatformSlug || subPlatformIdentity || "");
}

function getRequestLimitRule({ policyPlatform, action }) {
    const normalizedAction = String(action || "code").toLowerCase();

    if (policyPlatform === "chatgpt") {
        return {
            limited: true,
            maxRequests: 2,
            countOnlyDeliveredCodes: true,
            message: "ChatGPT permite máximo 2 solicitudes por pedido mientras la contraseña actual siga siendo la misma.",
        };
    }

    if (policyPlatform === "netflix" && normalizedAction === "code") {
        return {
            limited: true,
            maxRequests: 2,
            countOnlyDeliveredCodes: true,
            message: "Netflix permite máximo 2 códigos de inicio de sesión por pedido mientras la contraseña actual siga siendo la misma.",
        };
    }

    if (policyPlatform === "prime") {
        return {
            limited: true,
            maxRequests: 1,
            countOnlyDeliveredCodes: true,
            message: "Prime Video permite 1 solicitud por pedido mientras la contraseña actual siga siendo la misma.",
        };
    }

    if (policyPlatform === "disney" && normalizedAction === "code") {
        return {
            limited: true,
            maxRequests: 1,
            countOnlyDeliveredCodes: true,
            message: "Disney permite un solo código por compra. Si ya fue entregado, contacta a Soporte.",
        };
    }

    return {
        limited: false,
        maxRequests: null,
        countOnlyDeliveredCodes: false,
        message: null,
    };
}

function normalizeCodeAction(action) {
    const value = String(action || "code").trim().toLowerCase();
    if (value === "temporary" || value === "approve") return value;
    return "code";
}

async function enforceNetflixActionRules({ orderNumber, requestedSlug, fingerprint, action }) {
    const normalizedAction = normalizeCodeAction(action);
    if (requestedSlug !== "netflix") return { blocked: false };

    const base = {
        orderId: orderNumber,
        platformSlugLower: requestedSlug,
        credentialFingerprint: fingerprint,
    };

    if (normalizedAction === "temporary") {
        const deliveredCount = await countDeliveredByFingerprint({
            ...base,
            requireCodeValue: true,
            messageLike: "OK:temporary%",
        });
        if (deliveredCount >= 1) {
            return {
                blocked: true,
                deliveredCount,
                limit: 1,
                message: "Netflix acceso temporal solo permite 1 código por pedido mientras la contraseña actual siga siendo la misma.",
            };
        }
        return { blocked: false };
    }

    const loginCodeCount = await countDeliveredByFingerprint({
        ...base,
        requireCodeValue: true,
        messageNotLike: "OK:temporary%",
    });
    const approvalCount = await countDeliveredByFingerprint({
        ...base,
        requireEmptyCode: true,
        // La accion se registra cuando se entrega el enlace oficial. El navegador
        // no puede leer la respuesta final de Netflix desde una peticion no-cors.
        // Por eso "approve-link-delivered" tambien cuenta como una aprobacion.
        messageLike: "OK:approve%",
    });

    if (normalizedAction === "code" && approvalCount >= 1) {
        return {
            blocked: true,
            deliveredCount: approvalCount,
            limit: 1,
            message: "Netflix ya tiene una solicitud de inicio de sesión aprobada para este pedido. No se puede solicitar código de inicio.",
        };
    }
    if (normalizedAction === "approve" && loginCodeCount >= 1) {
        return {
            blocked: true,
            deliveredCount: loginCodeCount,
            limit: 1,
            message: "Netflix ya entregó código de inicio de sesión para este pedido. No se puede aprobar nueva solicitud de inicio.",
        };
    }
    if (normalizedAction === "code" && loginCodeCount >= 1) {
        return {
            blocked: true,
            deliveredCount: loginCodeCount,
            limit: 1,
            message: "Netflix permite 1 código de inicio de sesión por pedido mientras la contraseña actual siga siendo la misma.",
        };
    }
    if (normalizedAction === "approve" && approvalCount >= 1) {
        return {
            blocked: true,
            deliveredCount: approvalCount,
            limit: 1,
            message: "Netflix permite aprobar 1 nueva solicitud de inicio de sesión por pedido mientras la contraseña actual siga siendo la misma.",
        };
    }

    return { blocked: false };
}

async function withTimeout(promise, ms, timeoutMessage) {
    let timer = null;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => {
                    const err = new Error(timeoutMessage || "Operation timed out");
                    err.code = "ETIMEDOUT";
                    reject(err);
                }, ms);
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

async function requestCodeForOrder({ orderNumber, platformSlug, user, action = "code" }) {
    const requestedSlug = toCodeSlug(platformSlug);
    const normalizedAction = normalizeCodeAction(action);

    let plat;
    if (requestedSlug === "chatgpt") {
        plat = {
            slug: "chatgpt",
            gmail_from: "tm.openai.com",
            code_regex: CHATGPT_CODE_REGEX,
            max_age_minutes: 15,
            is_active: 1,
        };
    } else {
        plat = await getCodePlatformBySlug(requestedSlug);
    }

    // ✅ Fallback hardcoded para Netflix si no existe en BD
    if (!plat && requestedSlug === "netflix") {
        plat = { slug: "netflix", gmail_from: "netflix.com", is_active: 1, max_age_minutes: 15 };
    }
    if (!plat && requestedSlug === "disney") {
        plat = { slug: "disney", gmail_from: "disneyplus.com", code_regex: "([0-9]{6})", is_active: 1, max_age_minutes: 10 };
    }

    if (!plat || Number(plat.is_active) !== 1) {
        console.error(`[requestCode] Plataforma no encontrada o inactiva: ${requestedSlug}`);
        return { http: 404, body: { ok: false, status: "platform_unavailable", message: `Plataforma '${requestedSlug}' no disponible` } };
    }

    const sub = await getSubscriptionWithAccount(orderNumber);
    if (!sub) {
        console.error(`[requestCode] Pedido no encontrado: ${orderNumber}`);
        return {
            http: 404,
            body: { ok: false, status: "subscription_missing", message: `Suscripción #${orderNumber} no encontrada` },
            meta: { sub: null, plat },
        };
    }

    const buyerEmail = String(sub.userEmail || "").toLowerCase();
    const soldAccountEmail = String(sub.accountEmail || "").toLowerCase();

    if (!sub.platformAccountId || !soldAccountEmail) {
        return {
            http: 400,
            body: {
                ok: false,
                status: "no_account",
                message: "Este pedido aún no tiene cuenta asignada.",
            },
            meta: { sub, plat, buyerEmail, soldAccountEmail },
        };
    }

    const fingerprint = credFingerprint(sub.accountPassword, sub.accountPin);

    const role = user?.role || "user";
    const isAdmin = String(role).toLowerCase() === "admin";
    const requestedByUserId = user?.id ?? user?.sub ?? null;

    if (!isAdmin && Number(sub.userId) !== Number(requestedByUserId)) {
        return {
            http: 403,
            body: { ok: false, status: "unauthorized", message: "No autorizado" },
            meta: { sub, plat, fingerprint, buyerEmail },
        };
    }

    const rawFromSub = pickPlatformIdentityFromSub(sub);
    const expectedCodeSlug = toCodeSlug(rawFromSub);
    const policyPlatform = resolvePolicyPlatform({
        requestPlatformSlug: platformSlug,
        subPlatformIdentity: rawFromSub,
    });

    if (expectedCodeSlug !== requestedSlug) {
        return {
            http: 403,
            body: {
                ok: false,
                status: "platform_mismatch",
                message: "Plataforma no coincide con el pedido",
                debug: {
                    requestedSlug,
                    expectedCodeSlug,
                    rawFromSub,
                    sub_platformSlug: sub.platformSlug,
                    sub_platformName: sub.platformName,
                },
            },
            meta: { sub, plat, fingerprint, soldAccountEmail },
        };
    }

    if (requestedSlug === "disney" && normalizedAction !== "code") {
        return {
            http: 400,
            body: { ok: false, status: "wrong_action", message: "Disney solo permite solicitar el código de acceso." },
            meta: { sub, plat, fingerprint, soldAccountEmail },
        };
    }

    const subscriptionStatus = String(sub.status || "").toLowerCase();
    const isActive = subscriptionStatus === "active";
    const notExpired = !sub.expires_at || !isStoredDateOnlyExpired(sub.expires_at);
    const isExpired = subscriptionStatus === "expired" || !notExpired;
    if ((!isActive || !notExpired) && !(isAdmin && isExpired)) {
        return {
            http: 400,
            body: { ok: false, status: "subscription_inactive", message: "Pedido/cuenta no activa o vencida" },
            meta: { sub, fingerprint, soldAccountEmail },
        };
    }

    let disneyPurchaseTimestamp = null;
    if (requestedSlug === "disney") {
        const purchaseWindow = checkDisneyPurchaseWindow(sub.purchaseCreatedAt);
        const adminMayUseExpiredPurchaseWindow = purchaseWindow.status === "purchase_window_expired"
            && isDisneyPurchaseWindowExemptAdmin(user);
        if (!sub.purchaseOrderId || (!purchaseWindow.allowed && !adminMayUseExpiredPurchaseWindow)) {
            const expired = purchaseWindow.status === "purchase_window_expired";
            return {
                http: expired ? 410 : 409,
                body: {
                    ok: false,
                    status: purchaseWindow.status,
                    message: expired
                        ? `Ya pasaron más de ${DISNEY_CODE_WINDOW_MINUTES} minutos desde la compra. El código de Disney ya no se entrega desde esta página; contacta a Soporte.`
                        : "No se pudo validar la fecha de compra de esta suscripción. Contacta a Soporte para revisar tu acceso.",
                },
                meta: { sub, plat, fingerprint, soldAccountEmail, policyPlatform },
            };
        }
        disneyPurchaseTimestamp = sub.purchaseCreatedAt;
    }

    if (requestedSlug === "disney") {
        const deliveredCount = await countDisneyDeliveredForPurchase({
            subscriptionId: orderNumber,
            purchasedAt: disneyPurchaseTimestamp,
        });
        if (deliveredCount >= 1) {
            return {
                http: 429,
                body: {
                    ok: false,
                    status: "code_already_delivered",
                    message: "Ya se entregó el único código permitido para esta compra de Disney. Si no pudiste usarlo, contacta a Soporte.",
                    limit: 1,
                    deliveredCount,
                },
                meta: { sub, plat, fingerprint, soldAccountEmail, policyPlatform, deliveredCount },
            };
        }
    }

    // El administrador necesita poder revisar nuevamente una cuenta para soporte.
    // Los límites siguen aplicando a los clientes, pero no a las consultas internas.
    const netflixRule = isAdmin
        ? { blocked: false }
        : await enforceNetflixActionRules({
            orderNumber,
            requestedSlug,
            fingerprint,
            action: normalizedAction,
        });
    if (netflixRule.blocked) {
        return {
            http: 429,
            body: {
                ok: false,
                status: "blocked",
                message: netflixRule.message,
                limit: netflixRule.limit,
                deliveredCount: netflixRule.deliveredCount,
                resetRule: "El contador se reinicia cuando cambia la contraseña o PIN de la cuenta.",
            },
            meta: { sub, plat, fingerprint, soldAccountEmail, policyPlatform, deliveredCount: netflixRule.deliveredCount },
        };
    }

    const limitRule = isAdmin
        ? { limited: false, maxRequests: null, countOnlyDeliveredCodes: false, message: null }
        : getRequestLimitRule({ policyPlatform, action: normalizedAction });
    if (limitRule.limited && requestedSlug !== "netflix" && requestedSlug !== "disney") {
        const deliveredCount = await countDeliveredByFingerprint({
            orderId: orderNumber,
            platformSlugLower: requestedSlug,
            credentialFingerprint: fingerprint,
            requireCodeValue: limitRule.countOnlyDeliveredCodes,
        });

        if (deliveredCount >= limitRule.maxRequests) {
            return {
                http: 429,
                body: {
                    ok: false,
                    status: "blocked",
                    message: limitRule.message,
                    limit: limitRule.maxRequests,
                    deliveredCount,
                    resetRule: "El contador se reinicia cuando cambia la contraseña o PIN de la cuenta.",
                },
                meta: { sub, plat, fingerprint, soldAccountEmail, policyPlatform, deliveredCount },
            };
        }
    }

    // Para Netflix, la asignación activa del listado de Proveedores es la fuente
    // de verdad; el campo de inventario solo cubre cuentas sin asignación allí.
    let accountCodeProvider = STRBX_PROVIDER;
    if (requestedSlug === "netflix") {
        const listedProviderName = await getProviderForNetflixAccountEmail(soldAccountEmail);
        accountCodeProvider = resolveNetflixAccountCodeProvider({
            listedProviderName,
            inventoryProvider: sub.accountCodeProvider,
        });
    }
    const jeffProviderConfig = getJeffProviderConfigForProvider(accountCodeProvider, process.env, {
        slug: requestedSlug,
    });
    const storetoolsProviderConfig = getStoretoolsProviderConfigForProvider(accountCodeProvider, process.env, {
        slug: requestedSlug,
    });
    const liveonixProviderConfig = getLiveonixProviderConfigForProvider(accountCodeProvider, process.env, {
        slug: requestedSlug,
    });
    if (
        ["code", "temporary"].includes(normalizedAction)
        && accountCodeProvider === JEFF_PREMIUM_PROVIDER
        && !jeffProviderConfig.enabled
    ) {
        return {
            http: 503,
            body: {
                ok: false,
                status: "provider_config_error",
                message: "El proveedor externo de códigos no está disponible en este momento. Intenta nuevamente más tarde.",
            },
            meta: { sub, plat, fingerprint, soldAccountEmail, policyPlatform },
        };
    }
    if (
        ["code", "temporary"].includes(normalizedAction)
        && accountCodeProvider === STORETOOLS_PROVIDER
        && !storetoolsProviderConfig.enabled
    ) {
        return {
            http: 503,
            body: {
                ok: false,
                status: "provider_config_error",
                message: "El proveedor externo de códigos no está disponible en este momento. Intenta nuevamente más tarde.",
            },
            meta: { sub, plat, fingerprint, soldAccountEmail, policyPlatform },
        };
    }
    if (
        ["code", "temporary"].includes(normalizedAction)
        && accountCodeProvider === LIVEONIX_PROVIDER
        && !liveonixProviderConfig.enabled
    ) {
        return {
            http: 503,
            body: {
                ok: false,
                status: "provider_config_error",
                message: "El proveedor externo de códigos no está disponible en este momento. Intenta nuevamente más tarde.",
            },
            meta: { sub, plat, fingerprint, soldAccountEmail, policyPlatform },
        };
    }

    const lastReset = await getLastCodeReset({
        orderId: orderNumber,
        platformSlugLower: requestedSlug,
        credentialFingerprint: fingerprint,
    });
    // No bloqueamos la revisión administrativa con la reserva de una solicitud
    // del cliente. La consulta del admin queda registrada, pero no consume cupo.
    const reservation = isAdmin && requestedSlug !== "disney"
        ? null
        : await reserveCodeRequest({
            orderId: orderNumber,
            platformSlug: requestedSlug,
            action: normalizedAction,
            credentialFingerprint: requestedSlug === "disney"
                ? credFingerprint(`disney-purchase-${sub.purchaseOrderId}`, "")
                : fingerprint,
            resetMarker: requestedSlug === "disney" ? Number(sub.purchaseOrderId) : lastReset?.id || 0,
            allowCompletedReuse: requestedSlug !== "netflix" && requestedSlug !== "disney" && !limitRule.limited,
        });
    if (reservation?.inProgress) {
        return {
            http: 409,
            body: {
                ok: false,
                status: "request_in_progress",
                message: "Ya hay una solicitud de codigo en proceso. Espera unos segundos antes de intentar nuevamente.",
            },
            meta: { sub, plat, fingerprint, soldAccountEmail, policyPlatform, reservation },
        };
    }
    if (reservation?.completed) {
        return {
            http: 429,
            body: {
                ok: false,
                status: "blocked",
                message: "Ya se proceso una solicitud para esta cuenta. El contador se reinicia al cambiar la contrasena, el PIN o mediante el reinicio autorizado.",
            },
            meta: { sub, plat, fingerprint, soldAccountEmail, policyPlatform, reservation },
        };
    }

    // 7) Extraer código del portal externo, Gmail o flujo especial de Netflix.
    let fetchingResult;

    try {
        if (
            ["code", "temporary"].includes(normalizedAction)
            && accountCodeProvider === STORETOOLS_PROVIDER
            && storetoolsProviderConfig.enabled
        ) {
            fetchingResult = await withTimeout(
                fetchCodeFromStoretoolsProvider({
                    email: soldAccountEmail,
                    config: storetoolsProviderConfig,
                    action: normalizedAction,
                }),
                storetoolsProviderConfig.timeoutMs + 1000,
                "Tiempo de espera agotado consultando el proveedor externo."
            );
        } else if (
            ["code", "temporary"].includes(normalizedAction)
            && accountCodeProvider === LIVEONIX_PROVIDER
            && liveonixProviderConfig.enabled
        ) {
            fetchingResult = await withTimeout(
                fetchCodeFromLiveonixProvider({
                    email: soldAccountEmail,
                    config: liveonixProviderConfig,
                    action: normalizedAction,
                }),
                liveonixProviderConfig.timeoutMs + 1000,
                "Tiempo de espera agotado consultando el proveedor externo."
            );
        } else if (
            ["code", "temporary"].includes(normalizedAction)
            && accountCodeProvider === JEFF_PREMIUM_PROVIDER
            && jeffProviderConfig.enabled
        ) {
            fetchingResult = await withTimeout(
                fetchCodeFromJeffProvider({
                    email: soldAccountEmail,
                    config: jeffProviderConfig,
                    action: normalizedAction,
                }),
                // Jeff retries a timed-out search once, so the outer guard must
                // leave enough time for both attempts to finish.
                (jeffProviderConfig.timeoutMs * 2) + 2000,
                "Tiempo de espera agotado consultando el proveedor externo."
            );
        } else if (requestedSlug === "netflix") {
            fetchingResult = await withTimeout(
                fetchNetflixFlow({
                    toEmail: soldAccountEmail,
                    maxAgeMinutes: normalizedAction === "approve" ? 20 : 15,
                    action: normalizedAction,
                }),
                20000,
                "Tiempo de espera agotado consultando Netflix/Gmail."
            );
        } else if (requestedSlug === "disney") {
            fetchingResult = await withTimeout(
                fetchDisneyCodeFromGmail({
                    toEmail: soldAccountEmail,
                    gmailFromContains: plat.gmail_from || "disneyplus.com",
                    purchasedAt: disneyPurchaseTimestamp,
                }),
                20000,
                "Tiempo de espera agotado consultando Disney/Gmail."
            );
        } else if (requestedSlug === "appletv") {
            fetchingResult = await withTimeout(
                fetchAppleTvCodeFromGmail({ toEmail: soldAccountEmail }),
                20000,
                "Tiempo de espera agotado consultando Apple TV/Gmail."
            );
        } else if (requestedSlug === "crunchyroll" && normalizedAction === "approve") {
            fetchingResult = await withTimeout(
                fetchCrunchyrollApprovalFromGmail({ toEmail: soldAccountEmail }),
                25000,
                "Tiempo de espera agotado confirmando el ingreso en Crunchyroll."
            );
        } else {
            fetchingResult = await withTimeout(
                fetchCodeFromGmail({
                    toEmail: soldAccountEmail,
                    gmailFromContains: plat.gmail_from,
                    codeRegex: plat.code_regex,
                    maxAgeMinutes: Number(plat.max_age_minutes) || 15,
                }),
                20000,
                "Tiempo de espera agotado consultando Gmail."
            );
        }
    } catch (error) {
        console.error("[requestCode] fetch_failed", {
            orderNumber,
            requestedSlug,
            accountEmail: soldAccountEmail,
            message: error?.message || String(error),
        });
        return {
            http: 504,
            body: {
                ok: false,
                status: "fetch_timeout",
                message: "La busqueda del codigo tardó demasiado. Intenta nuevamente en unos segundos.",
            },
            meta: { sub, plat, fingerprint, soldAccountEmail, reservation, error: error?.message || String(error) },
        };
    }

    if (!fetchingResult.ok) {
        const fetchStatus = fetchingResult.status || "not_found";
        const serviceUnavailableStatuses = new Set([
            "config_error",
            "provider_config_error",
            "provider_auth_error",
            "provider_timeout",
            "provider_unavailable",
            "provider_layout_changed",
            "imap_auth_error",
            "imap_error",
            "imap_timeout",
            "imap_tls_error",
            "approval_mailbox_error",
            "approval_request_failed",
        ]);
        const disneyBlockedStatuses = new Set([
            "device_already_entered",
            "purchase_window_expired",
            "purchase_time_unavailable",
            "code_already_delivered",
        ]);
        return {
            http: serviceUnavailableStatuses.has(fetchStatus) ? 503 : disneyBlockedStatuses.has(fetchStatus) ? 409 : 404,
            body: {
                ok: false,
                status: fetchStatus,
                message: policyPlatform === "netflix" && normalizedAction === "code"
                    ? "No se encontró un código de Inicio de 4 dígitos. Solicita uno nuevo desde Netflix y vuelve a intentarlo."
                    : fetchingResult.message || "No se encontró código",
            },
            meta: { sub, plat, fingerprint, soldAccountEmail, reservation, gmailResult: fetchingResult },
        };
    }

    const netflixLoginCode = policyPlatform === "netflix" && normalizedAction === "code";
    if (["code", "temporary"].includes(normalizedAction) && !isValidAccessCode(
        fetchingResult.code,
        { expectedLength: netflixLoginCode ? 4 : 0 },
    )) {
        return {
            http: 404,
            body: {
                ok: false,
                status: "provider_code_not_found",
                message: netflixLoginCode
                    ? "El proveedor no devolvió un código de Inicio de 4 dígitos. Solicita uno nuevo desde Netflix y vuelve a intentarlo."
                    : "El proveedor no devolvió un código de acceso válido.",
            },
            meta: { sub, plat, fingerprint, soldAccountEmail, reservation, gmailResult: fetchingResult },
        };
    }

    // 8) ok (puede ser código puro o aprobación)
    const responseBody = {
        ok: true,
        orderNumber: Number(orderNumber),
        platform: requestedSlug === "appletv" ? "Apple TV" : requestedSlug === "crunchyroll" ? "Crunchyroll" : requestedSlug,
        type: fetchingResult.type || "code",
    };

    if (["approval", "approval_link"].includes(fetchingResult.type)) {
        responseBody.deviceName = fetchingResult.deviceName;
        if (requestedSlug === "crunchyroll") {
            responseBody.message = "Ya se aprobó tu ingreso en Crunchyroll. Refresca la pestaña del dispositivo para continuar.";
        }
        if (fetchingResult.type === "approval_link") {
            responseBody.approvalUrl = fetchingResult.approvalUrl;
            responseBody.message = "Abre Netflix para confirmar el dispositivo.";
        }
    } else {
        responseBody.code = fetchingResult.code;
    }

    return {
        http: 200,
        body: responseBody,
        meta: { sub, plat, fingerprint, soldAccountEmail, reservation, gmailResult: fetchingResult },
    };
}

module.exports = {
    requestCodeForOrder,
    normalizeSlug,
    __test: { isValidAccessCode, resolveNetflixAccountCodeProvider },
};
