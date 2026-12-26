import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { useAuth } from "../context/AuthContext.jsx";
import { apiGet, apiPost, apiLogout } from "../api/api";
import Sidebar from "../components/dashboard/Sidebar.jsx";
import "../styles/codes.css";

/* ─── Plataformas con colores de marca y nombres de archivo correctos ─── */
const PLATFORMS = [
    { slug: "chat-gpt-cuenta-personal-solo-un-dispositivo", logoSlug: "chatgpt", label: "ChatGpt Cuenta Personal", icon: "🤖", accent: "#10a37f", bg: "rgba(16,163,127,0.12)", border: "rgba(16,163,127,0.3)" },
    { slug: "chatgpt-business", logoSlug: "chatgpt", label: "ChatGPT Business", icon: "💼", accent: "#10a37f", bg: "rgba(16,163,127,0.10)", border: "rgba(16,163,127,0.3)" },
    { slug: "spotify", logoSlug: "spotify-3-meses", label: "Spotify", icon: "🎵", accent: "#1db954", bg: "rgba(29,185,84,0.12)", border: "rgba(29,185,84,0.3)" },
    { slug: "netflix", logoSlug: "netflix", label: "Netflix", icon: "🎬", accent: "#e50914", bg: "rgba(229,9,20,0.12)", border: "rgba(229,9,20,0.3)" },
    { slug: "prime", logoSlug: "prime-video", label: "Prime Video", icon: "📦", accent: "#00a8e1", bg: "rgba(0,168,225,0.12)", border: "rgba(0,168,225,0.3)" },
    { slug: "disney", logoSlug: "disney", label: "Disney+", icon: "✨", accent: "#1d4ed8", bg: "rgba(29,78,216,0.12)", border: "rgba(29,78,216,0.3)" },
    { slug: "crunchyroll", logoSlug: "Crunchyroll", label: "Crunchyroll", icon: "◉", accent: "#f47521", bg: "rgba(244,117,33,0.12)", border: "rgba(244,117,33,0.3)" },
    { slug: "appletv", logoSlug: "apple-tv", label: "Apple TV", icon: "A", accent: "#a3a3a3", bg: "rgba(163,163,163,0.12)", border: "rgba(163,163,163,0.3)" },
    { slug: "youtube-premium-totp", logoSlug: "youtube-music", label: "YouTube", icon: "▶", accent: "#ff0033", bg: "rgba(255,0,51,0.12)", border: "rgba(255,0,51,0.3)" },
];

const DISPLAY_PLATFORMS = PLATFORMS
    .filter((platform) => platform.slug !== "chatgpt-business");
const DISNEY_CODE_WINDOW_EXEMPT_ADMIN_EMAIL = "cuentastrbx@gmail.com";

/* ─── Estilos globales del componente (fuera del render para no recrear en cada update) ─── */
const S = {
    card: {
        background: "linear-gradient(180deg, var(--card), var(--card2))",
        border: "1px solid var(--stroke)",
        borderRadius: 18,
        boxShadow: "var(--shadow)",
        backdropFilter: "blur(14px)",
    },
    sectionTitle: { margin: 0, fontSize: 14, fontWeight: 800, color: "var(--text)", letterSpacing: "-0.2px" },
    sectionIcon: {
        width: 30, height: 30, borderRadius: 8, display: "flex", alignItems: "center",
        justifyContent: "center", fontSize: 13, flexShrink: 0,
    },
};

/* ─── FAQ con accordion ─── */
function FaqItem({ q, a }) {
    const [open, setOpen] = useState(false);
    return (
        <motion.div
            animate={{ background: open ? "rgba(13,166,242,0.05)" : "transparent" }}
            style={{ border: "1px solid var(--stroke)", borderRadius: 12, overflow: "hidden", cursor: "pointer" }}
            onClick={() => setOpen(o => !o)}
        >
            <div style={{ padding: "13px 16px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{q}</span>
                <motion.span animate={{ rotate: open ? 180 : 0 }} style={{ fontSize: 12, color: "var(--accent)", flexShrink: 0 }}>▾</motion.span>
            </div>
            <AnimatePresence>
                {open && (
                    <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: "hidden" }}>
                        <div style={{ padding: "0 16px 13px", fontSize: 12, color: "var(--muted)", lineHeight: 1.7 }}>{a}</div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.div>
    );
}

/* ─── Campo credencial ─── */
function CredField({ label, value, icon }) {
    const [copied, setCopied] = useState(false);

    async function copy() {
        await navigator.clipboard.writeText(String(value));
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    }

    const IB = {
        width: 28, height: 28, borderRadius: 7, flexShrink: 0,
        background: "rgba(13,166,242,0.1)", border: "1px solid rgba(13,166,242,0.2)",
        color: "var(--accent)", fontSize: 12, cursor: "pointer",
        display: "flex", alignItems: "center", justifyContent: "center",
        transition: "all 0.15s",
    };

    return (
        <div style={{ background: "var(--input-bg)", border: "1px solid var(--stroke)", borderRadius: 10, padding: "11px 13px", display: "flex", alignItems: "center", gap: 11 }}>
            <div style={{ width: 28, height: 28, borderRadius: 7, background: "rgba(13,166,242,0.12)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontSize: 13 }}>{icon}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 9, fontWeight: 800, color: "var(--accent)", textTransform: "uppercase", letterSpacing: "1px", marginBottom: 3 }}>{label}</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)", wordBreak: "break-all" }}>
                    {value}
                </div>
            </div>
            <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                <button onClick={copy} style={{ ...IB, background: copied ? "rgba(16,185,129,0.2)" : IB.background, border: copied ? "1px solid rgba(16,185,129,0.4)" : IB.border, color: copied ? "#10b981" : IB.color }}>
                    {copied ? "✓" : "⎘"}
                </button>
            </div>
        </div>
    );
}

function SearchLoading({ platform }) {
    return (
        <motion.div
            role="status"
            aria-live="polite"
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            style={{
                display: "flex", alignItems: "center", gap: 12, padding: "13px 14px",
                borderRadius: 10, background: "rgba(13,166,242,0.08)",
                border: "1px solid rgba(13,166,242,0.28)",
            }}
        >
            <motion.div
                aria-hidden="true"
                animate={{ rotate: 360 }}
                transition={{ duration: 1, repeat: Infinity, ease: "linear" }}
                style={{
                    width: 24, height: 24, borderRadius: "50%", flexShrink: 0,
                    border: "3px solid rgba(13,166,242,0.2)", borderTopColor: "var(--accent)",
                }}
            />
            <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ color: "var(--text)", fontSize: 12, fontWeight: 800 }}>Buscando tu código</div>
                <div style={{ color: "var(--muted)", fontSize: 11, marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    Consultando {platform?.label || "el proveedor"}
                </div>
            </div>
            <div aria-hidden="true" style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                {[0, 1, 2].map((delay) => (
                    <motion.span
                        key={delay}
                        animate={{ opacity: [0.25, 1, 0.25], scale: [0.8, 1, 0.8] }}
                        transition={{ duration: 0.9, repeat: Infinity, delay: delay * 0.15 }}
                        style={{ width: 5, height: 5, borderRadius: "50%", background: "var(--accent)" }}
                    />
                ))}
            </div>
        </motion.div>
    );
}

function getSafeNetflixApprovalUrl(rawUrl) {
    try {
        const parsed = new URL(String(rawUrl || ""));
        const host = parsed.hostname.toLowerCase();
        const isNetflixHost = host === "netflix.com" || host === "www.netflix.com";
        const action = String(parsed.searchParams.get("action") || "").trim().toLowerCase();
        const isRejectAction = ["reject", "rejected", "deny", "denied", "cancel", "cancelled", "rechazar"].includes(action);
        if (
            parsed.protocol !== "https:"
            || !isNetflixHost
            || parsed.pathname.toLowerCase() !== "/ilum"
            || !String(parsed.searchParams.get("code") || "").trim()
            || isRejectAction
        ) {
            return "";
        }
        parsed.hash = "";
        return parsed.toString();
    } catch (_) {
        return "";
    }
}

/* ─── Status card ─── */
function StatusCard({ d, onRetry }) {
    if (!d || d.ok !== false) return null;
    const st = String(d.status || "").toLowerCase();
    const hasLimitDetails = st === "blocked" && Number.isFinite(Number(d.limit)) && Number.isFinite(Number(d.deliveredCount));
    const limitUsageText = hasLimitDetails ? `${Number(d.deliveredCount)} de ${Number(d.limit)} solicitudes usadas` : "";
    const cfg = {
        wrong_action: { icon: "!", title: "Accion de Netflix incorrecta", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
        expired: { icon: "⏱️", title: "Vencido", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
        purchase_window_expired: { icon: "⏱️", title: "Ventana de Disney vencida", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
        purchase_time_unavailable: { icon: "🧾", title: "No se pudo validar la compra", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
        device_already_entered: { icon: "📺", title: "Disney detectó un nuevo inicio de sesión", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
        code_already_delivered: { icon: "🚫", title: "Código de Disney ya entregado", color: "#ef4444", bg: "rgba(239,68,68,0.1)", border: "rgba(239,68,68,0.3)" },
        blocked: { icon: "🚫", title: "Límite alcanzado", color: "#ef4444", bg: "rgba(239,68,68,0.1)", border: "rgba(239,68,68,0.3)" },
        no_account: { icon: "🧾", title: "Sin cuenta asignada", color: "var(--accent)", bg: "rgba(13,166,242,0.07)", border: "rgba(13,166,242,0.25)" },
        provider_code_not_found: { icon: "📨", title: "Código aún no disponible", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
        provider_timeout: { icon: "⏳", title: "La consulta tardó demasiado", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
        provider_unavailable: { icon: "🌐", title: "Servicio no disponible", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
        provider_auth_error: { icon: "🔐", title: "No se pudo validar el acceso", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
        provider_layout_changed: { icon: "🧩", title: "Servicio actualizado", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
        imap_auth_error: { icon: "📬", title: "Buzón de códigos no disponible", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
        imap_error: { icon: "📬", title: "Buzón de códigos no disponible", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
        config_error: { icon: "⚙️", title: "Servicio no configurado", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
    }[st] || { icon: "⚠️", title: "Aviso", color: "#f59e0b", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" };
    return (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
            style={{ background: cfg.bg, border: `1px solid ${cfg.border}`, borderRadius: 10, padding: "12px 14px" }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: cfg.color, marginBottom: 3 }}>{cfg.icon} {cfg.title}</div>
            <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.5 }}>{d.message || "Ocurrió un problema."}</div>
            {hasLimitDetails ? (
                <div style={{ marginTop: 10, display: "grid", gap: 8 }}>
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 6, width: "fit-content", borderRadius: 999, padding: "5px 9px", background: "rgba(239,68,68,0.12)", border: "1px solid rgba(239,68,68,0.25)", color: "#fecaca", fontSize: 11, fontWeight: 800 }}>
                        <span>Uso actual:</span>
                        <span>{limitUsageText}</span>
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--text)", lineHeight: 1.55 }}>
                        No puedes pedir otro codigo con estas credenciales actuales.
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--muted)", lineHeight: 1.55 }}>
                        {d.resetRule || "El contador se reinicia cuando cambian las credenciales de la cuenta."}
                    </div>
                </div>
            ) : null}
            {st === "wrong_action" && d.expectedAction && onRetry ? (
                <button
                    type="button"
                    onClick={() => onRetry(d.expectedAction)}
                    style={{ marginTop: 10, border: "1px solid rgba(13,166,242,0.4)", borderRadius: 8, padding: "8px 11px", background: "rgba(13,166,242,0.12)", color: "var(--accent)", fontFamily: "var(--font)", fontSize: 11, fontWeight: 800, cursor: "pointer" }}
                >
                    Usar {d.expectedAction === "code" ? "Inicio" : d.expectedAction === "temporary" ? "Temporal" : "Aprobar"}
                </button>
            ) : null}
        </motion.div>
    );
}

/* ─── Página ─── */
export default function Codes() {
    const navigate = useNavigate();
    const { user, setUser } = useAuth();
    const isAdmin = String(user?.role || "").toLowerCase() === "admin";
    const isDisneyWindowExemptAdmin = isAdmin
        && String(user?.email || "").trim().toLowerCase() === DISNEY_CODE_WINDOW_EXEMPT_ADMIN_EMAIL;

    const [orderNumber, setOrderNumber] = useState("");
    const [activePlatform, setActivePlatform] = useState(null);
    const [loadingSlug, setLoadingSlug] = useState(null);
    const [error, setError] = useState("");
    const [data, setData] = useState(null);
    const [pendingYoutubeRequest, setPendingYoutubeRequest] = useState(null);
    const [totpClock, setTotpClock] = useState(0);
    const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
    const feedbackRef = useRef(null);

    useEffect(() => {
        const handleResize = () => setViewportWidth(window.innerWidth);
        window.addEventListener("resize", handleResize);
        return () => window.removeEventListener("resize", handleResize);
    }, []);

    useEffect(() => {
        if (data?.type !== "totp") return undefined;
        const timer = window.setInterval(() => setTotpClock(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [data]);

    useEffect(() => {
        if (!error && !data) return;

        const timer = window.setTimeout(() => {
            feedbackRef.current?.scrollIntoView({
                behavior: "smooth",
                block: "start",
            });
        }, 120);

        return () => window.clearTimeout(timer);
    }, [data, error]);

    async function logout() {
        try { await apiLogout(); } catch { }
        setUser(null);
        navigate("/", { replace: true });
    }

    const canSearch = orderNumber.trim().length > 0 && !loadingSlug;
    const totpRemaining = data?.type === "totp" && data.expiresAt
        ? Math.min(30, Math.max(0, Math.ceil((data.expiresAt - totpClock) / 1000)))
        : 0;

    async function requestCode(slug, action = "code", confirmed = false) {
        if (!canSearch) return;
        if (slug === "youtube-premium-totp" && !confirmed) {
            setActivePlatform(slug);
            setPendingYoutubeRequest({ slug, action });
            return;
        }
        setPendingYoutubeRequest(null);
        setError(""); setData(null);
        setActivePlatform(slug);
        setLoadingSlug(`${slug}:${action}`);
        try {
            if (slug === "youtube-premium-totp") {
                const subscriptionId = Number(orderNumber.trim().replace(/^#/, ""));
                if (!Number.isSafeInteger(subscriptionId) || subscriptionId <= 0) {
                    setData({ ok: false, status: "invalid_order", message: "Ingresa el ID numérico de tu suscripción de YouTube." });
                    return;
                }
                const response = await apiGet(`/orders/${subscriptionId}/totp`, { timeoutMs: 60000 });
                if (!response.ok) {
                    const missingYoutubeSubscription = /suscripcion valida de youtube/i.test(String(response.data?.message || ""));
                    if (isAdmin && response.status === 404 && missingYoutubeSubscription) return;
                    setData({ ok: false, status: "totp_error", message: response.data?.message || "No se pudo consultar el código temporal." });
                    return;
                }
                setData({
                    ok: true,
                    type: "totp",
                    platform: "YouTube",
                    orderNumber: subscriptionId,
                    code: response.data.code,
                    expiresAt: Number(response.data.expiresAt),
                });
                return;
            }
            const body = { orderNumber: orderNumber.trim(), action };
            // External inbox providers can take longer than the default API
            // timeout; the backend still enforces its own bounded timeout.
            const r = await apiPost(`/api/codes/${slug}/request`, body, { timeoutMs: 95000 });
            if (!r.ok) {
                const fallbackMessage = r.status >= 500 ? "Time-out o error interno. Intenta más tarde." : "Error solicitando código";
                setData({
                    ok: false,
                    ...r.data,
                    status: r.data?.status || "error",
                    message: r.data?.message || fallbackMessage,
                });
                return;
            }
            if (r.data?.type === "approval_link") {
                // El clic del cliente en "Aprobar" es su confirmacion. Netflix
                // entrega un enlace de un solo uso, asi que se navega directo en
                // esta misma pestana y nunca se abre ni consume desde el servidor.
                const approvalUrl = getSafeNetflixApprovalUrl(r.data.approvalUrl);
                if (!approvalUrl) {
                    setData({
                        ok: false,
                        status: "invalid_approval_link",
                        message: "Netflix envio un enlace que no se pudo validar. Solicita uno nuevo.",
                    });
                    return;
                }
                window.location.assign(approvalUrl);
                return;
            }
            setData(r.data);
        } catch (e) {
            setError(e?.message || "Error de conexión");
        } finally {
            setLoadingSlug(null);
        }
    }

    function handlePlatformClick(slug, action = "code") {
        if (!canSearch) return;
        requestCode(slug, action);
    }

    const activeMeta = useMemo(() => DISPLAY_PLATFORMS.find(p => p.slug === activePlatform), [activePlatform]);
    const isMobile = viewportWidth <= 900;
    const isPhone = viewportWidth <= 640;
    const isTinyPhone = viewportWidth <= 420;

    /* ── Estilos ahora definidos fuera del componente (const S) ── */

    return (
        <div className="page-shell">
            <div className="page-shell-bg" aria-hidden>
            {/* Orbs decorativos nativos */}
            <div className="bg-orb orb-1" />
            <div className="bg-orb orb-2" />
            <div className="bg-grid" />
            </div>

            <div className="page-inner">
                {/* Sidebar */}
                <Sidebar
                    user={user} wallet={null} cartCount={0}
                    onOpenCart={() => { }}
                    onGoOrders={() => navigate("/orders")}
                    onGoRenewals={() => navigate("/renewals")}
                    onGoWallet={() => navigate("/topups")}
                    onGoAnalytics={() => navigate("/analytics")}
                    onGoCodes={() => navigate("/codes")}
                    onGoCodeLogs={() => navigate("/admin/code-logs")}
                    onGoAdmin={() => navigate("/admin")}
                    onGoExpirations={() => navigate("/expirations")}
                    onGoAdvertising={() => navigate("/advertising")}
                    onGoHome={() => navigate("/dashboard")}
                    onLogout={logout}
                />

                {/* ── MAIN: 2 columnas ── */}
                <main className="main" style={{
                    padding: isPhone ? "10px 4px 18px" : "20px 18px", display: "flex",
                    flexDirection: isMobile ? "column" : "row",
                    gap: isPhone ? 12 : 16, alignItems: "stretch",
                    background: "transparent", border: "none", boxShadow: "none", backdropFilter: "none",
                    overflow: "visible", paddingBottom: isPhone ? 28 : 20,
                }}>

                    {/* ════ IZQUIERDA: Formulario ════ */}
                    <motion.div initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.4 }}
                        style={{ ...S.card, flex: isMobile ? "1 1 auto" : "0 0 450px", width: isMobile ? "100%" : "auto", overflow: "hidden" }}>

                        {/* ── Header con glow ── */}
                        <div style={{ padding: isPhone ? "18px 16px 14px" : "20px 20px 16px", borderBottom: "1px solid var(--stroke)", textAlign: "center" }}>
                            {/* Icono central con glow */}
                            <div style={{ position: "relative", display: "inline-flex", marginBottom: 12 }}>
                                <div style={{ width: 52, height: 52, borderRadius: "50%", background: "linear-gradient(135deg,rgba(13,166,242,0.2),rgba(99,51,255,0.2))", border: "1.5px solid rgba(13,166,242,0.4)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, boxShadow: "0 0 24px rgba(13,166,242,0.25), inset 0 0 14px rgba(13,166,242,0.05)" }}>🔐</div>
                                {/* Anillo decorativo */}
                                <div style={{ position: "absolute", inset: -5, borderRadius: "50%", border: "1px solid rgba(13,166,242,0.12)", boxShadow: "0 0 12px rgba(13,166,242,0.08)" }} />
                            </div>
                            <h1 style={{ margin: "0 0 4px", fontSize: isPhone ? 18 : 20, fontWeight: 900, color: "var(--text)", letterSpacing: "-0.4px" }}>Códigos (V3)</h1>
                            <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>Obtén credenciales de acceso de tu pedido</p>
                        </div>

                        {/* ── Body ── */}
                        <div style={{ padding: isPhone ? "16px" : "18px 20px 20px", display: "flex", flexDirection: "column", gap: isPhone ? 13 : 15 }}>

                            {/* Input + botón inline */}
                            <div>
                                <label style={{ display: "block", fontSize: 10, fontWeight: 800, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "1px", marginBottom: 6 }}>
                                    {activePlatform === "youtube-premium-totp"
                                        ? (isAdmin ? "ID de venta / suscripción" : "ID numérico de suscripción")
                                        : "Número de pedido"}
                                </label>
                                <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
                                    <div style={{ display: "flex", gap: 8, minWidth: 0 }}>
                                        <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
                                            <span style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", fontSize: 13, pointerEvents: "none", color: "var(--muted)" }}>🧾</span>
                                            <input
                                                value={orderNumber}
                                                onChange={e => setOrderNumber(e.target.value)}
                                                onKeyDown={e => { if (e.key === "Enter" && activePlatform) requestCode(activePlatform); }}
                                                placeholder={activePlatform === "youtube-premium-totp" ? "#7179" : "#12345"}
                                                inputMode="numeric"
                                                style={{
                                                    width: "100%", height: 40, paddingLeft: 36, paddingRight: 12,
                                                    borderRadius: 10, fontSize: 13, fontWeight: 700,
                                                    background: "var(--input-bg)", color: "var(--text)",
                                                    border: "1px solid var(--stroke)", outline: "none",
                                                    fontFamily: "var(--font)", boxSizing: "border-box",
                                                    transition: "border-color 0.18s, box-shadow 0.18s",
                                                }}
                                                onFocus={e => { e.target.style.borderColor = "var(--accent)"; e.target.style.boxShadow = "0 0 0 3px rgba(13,166,242,0.15)"; }}
                                                onBlur={e => { e.target.style.borderColor = "var(--stroke)"; e.target.style.boxShadow = "none"; }}
                                            />
                                        </div>
                                    </div>
                                    {activePlatform === "youtube-premium-totp" ? (
                                        <div style={{ color: "var(--muted)", fontSize: 10, lineHeight: 1.45 }}>
                                            {isAdmin
                                                ? "Como administrador, usa el ID de venta que aparece en Inventario."
                                                : "Usa el ID de suscripción que aparece en Historial de Compras."}
                                        </div>
                                    ) : null}
                                </div>
                            </div>

                            {/* Grid plataformas */}
                            <div>
                                <label style={{ display: "block", fontSize: 10, fontWeight: 800, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "1px", marginBottom: 8 }}>
                                    Plataforma
                                </label>
                                <div style={{ display: "grid", gridTemplateColumns: isTinyPhone ? "1fr" : "1fr 1fr", gap: 8 }}>
                                    {DISPLAY_PLATFORMS.map(p => {
                                        const isActive = activePlatform === p.slug;
                                        const isNetflix = p.slug === "netflix";
                                        const isCrunchyroll = p.slug === "crunchyroll";
                                        const isYoutubeTotp = p.slug === "youtube-premium-totp";
                                        const isDisney = p.slug === "disney";
                                        const isLoading = String(loadingSlug || "").startsWith(`${p.slug}:`);
                                        return (
                                            <motion.div key={p.slug}
                                                whileHover={canSearch ? { scale: 1.03, boxShadow: `0 0 20px ${p.accent}40`, borderColor: p.accent } : {}}
                                                whileTap={{ scale: canSearch ? 0.97 : 1 }}
                                                onClick={() => !isNetflix && handlePlatformClick(p.slug, isCrunchyroll ? "approve" : "code")}
                                                style={{
                                                    display: "flex", flexDirection: "column", alignItems: "center", gap: 8,
                                                    padding: "16px 8px", borderRadius: 14,
                                                    background: isActive ? p.bg : "var(--input-bg)",
                                                    border: `1px solid ${isActive ? p.border : "var(--stroke)"}`,
                                                    cursor: canSearch ? "pointer" : "default", fontFamily: "var(--font)",
                                                    boxShadow: isActive ? `0 0 24px ${p.accent}35` : "none",
                                                    transition: "all 0.18s", opacity: !canSearch && !isActive ? 0.45 : 1,
                                                    position: "relative"
                                                }}
                                            >
                                                <div className={isDisney ? "codesDisneyLogoFrame" : undefined} style={!isDisney ? {
                                                    width: 44,
                                                    height: 44,
                                                    borderRadius: 12,
                                                    background: "var(--card)",
                                                    border: `1.5px solid ${p.accent}`,
                                                    boxShadow: `0 0 14px ${p.accent}70, inset 0 0 10px ${p.accent}25`,
                                                    display: "flex", alignItems: "center", justifyContent: "center",
                                                    overflow: "hidden",
                                                    flexShrink: 0,
                                                } : undefined}>
                                                    {p.logoSlug ? (
                                                        <img src={`/platform-logos/${p.logoSlug}.png`} alt={p.label}
                                                            className={isDisney ? "codesDisneyLogo" : undefined}
                                                            style={!isDisney
                                                                ? { width: "100%", height: "100%", objectFit: isYoutubeTotp ? "contain" : "cover", mixBlendMode: "normal", background: isYoutubeTotp ? "#000" : "transparent", borderRadius: isYoutubeTotp ? 8 : 0 }
                                                                : undefined}
                                                            onError={e => { e.target.style.display = "none"; e.target.parentElement.textContent = p.icon; }}
                                                        />
                                                    ) : <span aria-hidden="true" style={{ fontSize: 24, fontWeight: 900, color: p.accent }}>{p.icon}</span>}
                                                </div>
                                                <span style={{ fontSize: 12, fontWeight: 800, color: isActive ? p.accent : "var(--text)", lineHeight: 1.15, letterSpacing: "0.2px", textAlign: "center" }}>
                                                    {isLoading ? "..." : p.label}
                                                </span>
                                                {isNetflix || isCrunchyroll ? (
                                                    <div style={{ display: "grid", gridTemplateColumns: isNetflix ? "repeat(3, minmax(0, 1fr))" : "minmax(0, 1fr)", gap: 6, width: "100%", marginTop: 2 }}>
                                                        {(isNetflix ? [
                                                            { action: "code", label: "Inicio" },
                                                            { action: "approve", label: "Aprobar" },
                                                            { action: "temporary", label: "Temporal" },
                                                        ] : [{ action: "approve", label: "Aprobar ingreso" }]).map(item => {
                                                            const activeAction = loadingSlug === `${p.slug}:${item.action}`;
                                                            return (
                                                                <button
                                                                    key={item.action}
                                                                    type="button"
                                                                    disabled={!canSearch}
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        handlePlatformClick(p.slug, item.action);
                                                                    }}
                                                                    style={{
                                                                        height: 30,
                                                                        borderRadius: 9,
                                                                        border: `1px solid ${activeAction ? p.accent : p.border}`,
                                                                        background: activeAction ? `${p.accent}30` : "rgba(255,255,255,0.03)",
                                                                        color: activeAction ? p.accent : "var(--text)",
                                                                        fontFamily: "var(--font)",
                                                                        fontSize: 10,
                                                                        fontWeight: 900,
                                                                        cursor: canSearch ? "pointer" : "default",
                                                                    }}
                                                                >
                                                                    {item.label}
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                ) : null}
                                                {isNetflix ? (
                                                    <span style={{ fontSize: 9, color: "var(--muted)", textAlign: "center", lineHeight: 1.35 }}>
                                                        Inicio = codigo por correo | Temporal = acceso temporal
                                                    </span>
                                                ) : null}
                                                {isLoading && <span style={{ width: 10, height: 10, borderRadius: "50%", border: `2px solid ${p.accent}40`, borderTopColor: p.accent, display: "block", animation: "spin 0.7s linear infinite", position: "absolute", bottom: 12 }} />}
                                            </motion.div>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Estado animado de consulta */}
                            <AnimatePresence mode="wait">
                                {loadingSlug && <SearchLoading platform={activeMeta} />}
                            </AnimatePresence>

                            {/* Errores */}
                            <AnimatePresence>
                                {error && (
                                    <motion.div
                                        ref={feedbackRef}
                                        initial={{ opacity: 0, y: -4 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        exit={{ opacity: 0 }}
                                        style={{
                                            background: "rgba(239,68,68,0.1)",
                                            border: "1px solid rgba(239,68,68,0.3)",
                                            borderRadius: 9,
                                            padding: "10px 12px",
                                            fontSize: 12,
                                            color: "#ef4444",
                                            fontWeight: 700,
                                            scrollMarginTop: isPhone ? 92 : 24,
                                        }}
                                    >
                                        ❌ {error}
                                    </motion.div>
                                )}
                            </AnimatePresence>
                            <AnimatePresence>
                                {data?.ok === false && (
                                    <div ref={feedbackRef} style={{ scrollMarginTop: isPhone ? 92 : 24 }}>
                                        <StatusCard d={data} onRetry={(nextAction) => requestCode(activePlatform, nextAction)} />
                                    </div>
                                )}
                            </AnimatePresence>

                            {/* Resultado exitoso */}
                            <AnimatePresence>
                                {data?.ok && (
                                    <motion.div
                                        ref={feedbackRef}
                                        initial={{ opacity: 0, y: 12, scale: 0.96 }}
                                        animate={{ opacity: 1, y: 0, scale: 1 }}
                                        exit={{ opacity: 0 }}
                                        style={{
                                            background: "linear-gradient(135deg,rgba(13,166,242,0.06),rgba(99,51,255,0.06))",
                                            border: "1px solid rgba(13,166,242,0.2)",
                                            borderRadius: 12,
                                            padding: 14,
                                            boxShadow: "0 8px 28px rgba(13,166,242,0.08)",
                                            scrollMarginTop: isPhone ? 92 : 24,
                                        }}
                                    >
                                        {/* Badge plataforma */}
                                        <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 12, flexWrap: "wrap" }}>
                                            <div style={{ width: 22, height: 22, borderRadius: 6, background: `${activeMeta?.accent}20`, border: `1px solid ${activeMeta?.border || "rgba(13,166,242,0.3)"}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11 }}>
                                                {data.type === "totp" ? <img src="/platform-logos/youtube-music.png" alt="" style={{ width: 18, height: 18, objectFit: "contain", background: "#000", borderRadius: 4 }} /> : activeMeta?.icon}
                                            </div>
                                            <span style={{ fontSize: 10, fontWeight: 800, color: activeMeta?.accent || "var(--accent)", textTransform: "uppercase", letterSpacing: "0.8px" }}>{data.platform || activeMeta?.label}</span>
                                            <span style={{ marginLeft: "auto", fontSize: 10, color: "var(--muted)", fontFamily: "monospace", fontWeight: 600 }}>#{data.orderNumber}</span>
                                        </div>

                                        {data.type === "approval" ? (
                                            <div style={{ background: "rgba(16,185,129,0.08)", border: "1px solid rgba(16,185,129,0.3)", borderRadius: 10, padding: "16px", display: "flex", flexDirection: "column", gap: 6, alignItems: "center", textAlign: "center" }}>
                                                <div style={{ width: 40, height: 40, borderRadius: "50%", background: "linear-gradient(135deg,#10b981,#059669)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20, boxShadow: "0 0 20px rgba(16,185,129,0.3)", marginBottom: 4 }}>✅</div>
                                                <div style={{ fontSize: 15, fontWeight: 800, color: "#10b981" }}>{data.platform === "Crunchyroll" ? "Ingreso aprobado" : "Dispositivo Aprobado"}</div>
                                                {data.platform === "Crunchyroll" ? (
                                                    <div role="status" aria-live="polite" style={{ fontSize: 12, color: "var(--text)", fontWeight: 600 }}>{data.message}</div>
                                                ) : <>
                                                    <div style={{ fontSize: 12, color: "var(--text)", fontWeight: 600 }}>Has autorizado el inicio de sesión para:</div>
                                                    <div style={{ fontSize: 13, color: "var(--accent)", fontWeight: 800, background: "rgba(13,166,242,0.1)", padding: "4px 10px", borderRadius: 6, marginTop: 4 }}>{data.deviceName || "Tu Dispositivo"}</div>
                                                </>}
                                            </div>
                                        ) : (
                                            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                                                {data.code && (data.type !== "totp" || totpRemaining > 0) && (
                                                    <CredField label={data.type === "totp" ? "Código de Google Authenticator" : "Código de acceso"} value={data.code} icon="🔑" />
                                                )}
                                                {data.type === "totp" ? (
                                                    <div role="status" aria-live="polite" style={{ color: totpRemaining > 0 ? "var(--muted)" : "#f59e0b", fontSize: 11, textAlign: "center" }}>
                                                        {totpRemaining > 0 ? `Este código vence en ${totpRemaining} s.` : "El código venció. Consulta uno nuevo."}
                                                    </div>
                                                ) : null}
                                            </div>
                                        )}
                                    </motion.div>
                                )}
                            </AnimatePresence>

                            {/* Aviso */}
                            <div style={{ background: "rgba(99,51,255,0.08)", border: "1px solid rgba(99,51,255,0.22)", borderRadius: 9, padding: "10px 12px", display: "flex", gap: 8, alignItems: "flex-start" }}>
                                <span style={{ fontSize: 13, flexShrink: 0, color: "#8b5cf6" }}>ℹ</span>
                                <p style={{ margin: 0, fontSize: 11, color: "var(--muted)", lineHeight: 1.65 }}>
                                    {activePlatform === "appletv"
                                        ? <>Apple TV: el código de seis dígitos llega al correo de la cuenta y vence en 30 minutos.</>
                                        : activePlatform === "disney"
                                        ? (isDisneyWindowExemptAdmin
                                            ? <>Disney+: como administrador, puedes solicitar el código incluso después de los primeros 15 minutos. Se entrega <span style={{ color: "var(--text)", fontWeight: 800 }}>uno por compra</span> y se bloquea si Disney detecta un nuevo inicio de sesión.</>
                                            : <>Disney+: solicita el código dentro de los primeros 15 minutos. Se entrega <span style={{ color: "var(--text)", fontWeight: 800 }}>uno por compra</span> y se bloquea si Disney detecta un nuevo inicio de sesión. Si no aplica, contacta a Soporte.</>)
                                        : activePlatform === "youtube-premium-totp"
                                        ? (isAdmin
                                            ? <>Como administrador, puedes volver a solicitar el código cuando lo necesites. El código cambia cada 30 segundos.</>
                                            : <>El código cambia cada 30 segundos. Solo puedes consultarlo con una suscripción activa asignada a ti.</>)
                                        : <>Los códigos tienen validez mientras su suscripción esté activa. <span style={{ color: "var(--text)", fontWeight: 800 }}>1 código por pedido</span>. Si la clave cambia, podrás solicitarlo nuevamente.</>}
                                </p>
                            </div>
                        </div>
                    </motion.div>

                    {/* ════ DERECHA: Info panels ════ */}
                    <motion.div initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.4, delay: 0.08 }}
                        style={{ flex: 1, display: "flex", flexDirection: "column", gap: 14 }}>

                        {/* ── Cómo obtener tu código ── */}
                        <div style={{ ...S.card, padding: isPhone ? "16px" : "18px 20px" }}>
                            {/* Header */}
                            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
                                <div style={{ ...S.sectionIcon, background: "linear-gradient(135deg,rgba(13,166,242,0.15),rgba(99,51,255,0.15))", border: "1px solid rgba(13,166,242,0.2)" }}>📖</div>
                                <h2 style={S.sectionTitle}>¿Cómo obtener tu código?</h2>
                            </div>
                            {/* Steps — horizontal */}
                            <div style={{ display: "grid", gridTemplateColumns: isPhone ? "1fr" : "1fr 1fr 1fr", gap: 12 }}>
                                {[
                                    { n: "01", icon: "🔍", title: "Localiza tu pedido", desc: "Revisa tu correo de confirmación o en Historial de Compras.", color: "#00d4ff" },
                                    { n: "02", icon: "⌨️", title: "Ingresa el número", desc: "Escríbelo en el campo de la izquierda, elige la plataforma.", color: "#8b5cf6" },
                                    { n: "03", icon: "⚡", title: "Accede al instante", desc: "Recibirás tu código al instante para continuar.", color: "#10b981" },
                                ].map((s, i) => (
                                    <div key={i} style={{ padding: "14px 14px", background: "var(--input-bg)", border: "1px solid var(--stroke)", borderRadius: 12, position: "relative", overflow: "hidden" }}>
                                        {/* Número decorativo */}
                                        <div style={{ position: "absolute", right: 10, top: 8, fontSize: 28, fontWeight: 900, color: "rgba(13,166,242,0.06)", fontFamily: "monospace", lineHeight: 1 }}>{s.n}</div>
                                        <div style={{ width: 28, height: 28, borderRadius: 8, background: `${s.color}15`, border: `1px solid ${s.color}30`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, marginBottom: 10 }}>{s.icon}</div>
                                        <div style={{ fontSize: 12, fontWeight: 800, color: "var(--text)", marginBottom: 4 }}>Paso {s.n}. <span>{s.title}</span></div>
                                        <div style={{ fontSize: 11, color: "var(--muted)", lineHeight: 1.6 }}>{s.desc}</div>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* ── FAQ ── */}
                        <div style={{ ...S.card, padding: isPhone ? "16px" : "18px 20px" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
                                <div style={{ ...S.sectionIcon, background: "linear-gradient(135deg,rgba(99,51,255,0.15),rgba(13,166,242,0.15))", border: "1px solid rgba(99,51,255,0.2)" }}>❓</div>
                                <h2 style={S.sectionTitle}>Preguntas frecuentes</h2>
                            </div>
                            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                                <FaqItem q="¿Qué hago si mi código no funciona?" a="Contacta a soporte de inmediato. Nuestro equipo revisará tu cuenta y te asignará un nuevo acceso a la brevedad." />
                                <FaqItem q="¿Cuánto tiempo tarda en llegar mi código?" a="Los códigos son instantáneos. Si hay un retraso, verifica el número de pedido ingresado y vuelve a intentarlo." />
                                <FaqItem q="¿Es posible renovar mi suscripción actual?" a="Sí, puedes renovar desde la sección Historial de Compras antes de que venza tu suscripción actual." />
                                <FaqItem q="¿Puedo cambiar mi contraseña?" a="No modifiques la contraseña de la cuenta compartida, ya que esto podría bloquear el acceso a otros usuarios del plan." />
                            </div>
                        </div>

                        {/* ── Soporte banner ── */}
                        <motion.div
                            style={{ ...S.card, padding: isPhone ? "16px" : "16px 18px", display: "flex", alignItems: isPhone ? "flex-start" : "center", flexDirection: isPhone ? "column" : "row", gap: 14, position: "relative", overflow: "hidden" }}
                        >
                            {/* Fondo glow decorativo */}
                            <div style={{ position: "absolute", inset: 0, background: "linear-gradient(135deg,rgba(13,166,242,0.04) 0%,rgba(99,51,255,0.06) 100%)", pointerEvents: "none" }} />
                            <div style={{ width: 42, height: 42, borderRadius: 12, background: "linear-gradient(135deg,rgba(13,166,242,0.15),rgba(99,51,255,0.15))", border: "1px solid rgba(13,166,242,0.2)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20, flexShrink: 0, boxShadow: "0 0 16px rgba(13,166,242,0.1)" }}>🚀</div>
                            <div style={{ flex: 1, position: "relative", width: "100%" }}>
                                <div style={{ fontSize: 13, fontWeight: 800, color: "var(--text)", marginBottom: 2 }}>¿Necesitas ayuda?</div>
                                <div style={{ fontSize: 11, color: "var(--muted)", fontWeight: 500 }}>Nuestro equipo está disponible 24/7 para asistirte.</div>
                            </div>
                            <motion.button
                                whileHover={{ scale: 1.04, boxShadow: "0 0 24px rgba(13,166,242,0.35)" }}
                                whileTap={{ scale: 0.97 }}
                                onClick={() => navigate("/support")}
                                style={{
                                    padding: "9px 18px", borderRadius: 10, fontSize: 12, fontWeight: 800,
                                    background: "linear-gradient(135deg,var(--accent),#6333ff)",
                                    border: "none", color: "#fff", cursor: "pointer",
                                    fontFamily: "var(--font)", flexShrink: 0,
                                    boxShadow: "0 4px 16px rgba(13,166,242,0.25)",
                                    position: "relative",
                                    width: isPhone ? "100%" : "auto",
                                }}
                            >
                                Ir a Soporte →
                            </motion.button>
                        </motion.div>
                    </motion.div>
                </main>
                <AnimatePresence>
                    {pendingYoutubeRequest ? (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            onMouseDown={(event) => {
                                if (event.target === event.currentTarget) setPendingYoutubeRequest(null);
                            }}
                            style={{ position: "fixed", inset: 0, zIndex: 1100, display: "grid", placeItems: "center", padding: 16, background: "rgba(7,10,18,0.78)" }}
                        >
                            <motion.div
                                role="dialog"
                                aria-modal="true"
                                aria-labelledby="youtube-code-confirm-title"
                                initial={{ opacity: 0, y: 10, scale: 0.98 }}
                                animate={{ opacity: 1, y: 0, scale: 1 }}
                                exit={{ opacity: 0, y: 8, scale: 0.98 }}
                                style={{ width: "min(420px, 100%)", padding: 20, borderRadius: 14, background: "var(--card)", border: "1px solid var(--stroke)", boxShadow: "var(--shadow)" }}
                            >
                                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
                                    <img src="/platform-logos/youtube-music.png" alt="" style={{ width: 28, height: 28, objectFit: "contain", background: "#000", borderRadius: 6 }} />
                                    <h2 id="youtube-code-confirm-title" style={{ margin: 0, fontSize: 16, fontWeight: 800, color: "var(--text)" }}>¿Solicitar el código?</h2>
                                </div>
                                <p style={{ margin: "0 0 18px", fontSize: 13, lineHeight: 1.55, color: "var(--muted)" }}>
                                    El código es válido por 30 segundos. Confirma solo cuando estés listo para ingresarlo.
                                </p>
                                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
                                    <button
                                        type="button"
                                        onClick={() => setPendingYoutubeRequest(null)}
                                        style={{ minHeight: 40, padding: "8px 14px", borderRadius: 9, border: "1px solid var(--stroke)", background: "transparent", color: "var(--text)", font: "inherit", fontWeight: 700, cursor: "pointer" }}
                                    >
                                        Cancelar
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const request = pendingYoutubeRequest;
                                            setPendingYoutubeRequest(null);
                                            if (request) requestCode(request.slug, request.action, true);
                                        }}
                                        style={{ minHeight: 40, padding: "8px 14px", borderRadius: 9, border: "1px solid #ff0033", background: "#ff0033", color: "#fff", font: "inherit", fontWeight: 800, cursor: "pointer" }}
                                    >
                                        Sí, solicitar
                                    </button>
                                </div>
                            </motion.div>
                        </motion.div>
                    ) : null}
                </AnimatePresence>
            </div>
        </div>
    );
}
