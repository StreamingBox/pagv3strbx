import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Check, ChevronDown, CirclePause, DollarSign, Headphones, KeyRound, Pencil, Star, Unlock } from "lucide-react";
import { formatBogotaDate } from "../../utils/datetime.js";
import { splitProfileHistory } from "./profileHistory.js";

function DetailStat({ label, value, mono = false, tone = "default" }) {
    const toneColor = tone === "accent" ? "#0da6f2" : tone === "success" ? "#10b981" : tone === "warning" ? "#f59e0b" : "var(--text)";
    return (
        <div style={{ background: "rgba(255,255,255,0.03)", border: "1px solid var(--stroke2)", borderRadius: 14, padding: "14px 16px" }}>
            <div style={{ fontSize: 11, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 700 }}>{label}</div>
            <div style={{ marginTop: 6, fontSize: 14, fontWeight: 700, color: toneColor, fontFamily: mono ? "monospace" : "inherit", wordBreak: "break-word" }}>
                {value || "—"}
            </div>
        </div>
    );
}

function isYoutubeChannelAccount(account = {}) {
    const compact = `${account.platform_slug || ""} ${account.platform_name || ""}`
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
    return compact.includes("youtube") && (compact.includes("music") || /youtube(?:premium)?3(?:meses|months)/.test(compact));
}

function MiniPill({ label, tone = "default" }) {
    const styles = tone === "accent"
        ? { color: "#0da6f2", background: "rgba(13,166,242,0.12)", border: "1px solid rgba(13,166,242,0.28)" }
        : tone === "warning"
            ? { color: "#f59e0b", background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.28)" }
            : { color: "var(--text)", background: "rgba(255,255,255,0.05)", border: "1px solid var(--stroke2)" };

    return (
        <span style={{ ...styles, display: "inline-flex", alignItems: "center", padding: "6px 10px", borderRadius: 999, fontSize: 12, fontWeight: 700, maxWidth: "100%", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {label}
        </span>
    );
}

function getAccountState(account = {}) {
    const status = String(account.status || "").toLowerCase();
    const states = {
        available: { key: "available", label: "LIBRE", title: "Libre / disponible", color: "#10b981", background: "rgba(16,185,129,0.14)" },
        assigned: { key: "assigned", label: "OCUPADA", title: "Ocupada / asignada", color: "#0da6f2", background: "rgba(13,166,242,0.14)" },
        sold: { key: "sold", label: "OCUPADA", title: "Ocupada / vendida", color: "#8b5cf6", background: "rgba(139,92,246,0.14)" },
        inactive: { key: "inactive", label: "INACTIVA", title: "Inactiva", color: "#9ca3af", background: "rgba(107,114,128,0.14)" },
        down: { key: "down", label: "NO DISPONIBLE", title: "Caída / no disponible", color: "#ef4444", background: "rgba(239,68,68,0.14)" },
        expired: { key: "expired", label: "VENCIDA", title: "Vencida", color: "#f59e0b", background: "rgba(245,158,11,0.14)" },
        disabled: { key: "disabled", label: "DESHABILITADA", title: "Deshabilitada", color: "#9ca3af", background: "rgba(107,114,128,0.18)" },
        legacy_review: { key: "legacy_review", label: "REVISAR", title: "Revisión manual", color: "#fbbf24", background: "rgba(245,158,11,0.14)" },
    };
    return states[status] || { key: "unknown", label: "REVISAR", title: status || "Estado no confirmado", color: "var(--muted)", background: "rgba(255,255,255,0.06)" };
}

function AccountCurrentState({ account, detail }) {
    const state = getAccountState(account);
    const assignedEmail = account?.assigned_user_email || detail?.lastSubscription?.buyer_email || "";
    const expiration = account?.display_expires_at || account?.expires_at;
    const order = detail?.lastSubscription?.order_code || account?.current_order_code || "";
    let explanation = "No se pudo confirmar si está libre. Revisa el estado técnico antes de entregarla.";

    if (state.key === "available") {
        explanation = "Está libre: no tiene una asignación activa ni comprador asociado.";
    } else if (state.key === "assigned" || state.key === "sold") {
        explanation = `No está libre. Está vinculada${assignedEmail ? ` a ${assignedEmail}` : " a una suscripción activa"}${order ? ` mediante ${order}` : ""}.`;
    } else if (state.key === "expired") {
        explanation = "No está libre automáticamente: figura vencida y necesita revisión antes de volver a entregarse.";
    } else if (state.key === "inactive" || state.key === "down" || state.key === "disabled") {
        explanation = "No está disponible para entrega mientras conserve este estado técnico.";
    } else if (state.key === "legacy_review") {
        explanation = "No debe entregarse sin una revisión manual del administrador.";
    }

    return (
        <div style={{ marginBottom: 16, background: state.background, border: `1px solid ${state.color}66`, borderRadius: 14, padding: "14px 16px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                <div>
                    <div style={{ fontSize: 11, color: state.color, textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 900 }}>Estado actual</div>
                    <div style={{ marginTop: 5, color: "var(--text)", fontSize: 17, fontWeight: 900 }}>{state.title}</div>
                </div>
                <span style={{ color: state.color, fontSize: 12, fontWeight: 900, letterSpacing: "0.4px" }}>{state.label}</span>
            </div>
            <div style={{ marginTop: 7, color: "var(--text)", fontSize: 13, lineHeight: 1.5, fontWeight: 600 }}>{explanation}</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
                <MiniPill label={`Estado técnico: ${account?.status || "sin dato"}`} />
                {expiration && <MiniPill label={`Expira ${formatBogotaDate(expiration)}`} tone="warning" />}
            </div>
        </div>
    );
}

function getProfileState(profile = {}) {
    const state = profile.state || String(profile.status || "").toLowerCase();
    if (state === "available") {
        return { label: "LIBRE", color: "#10b981", background: "rgba(16,185,129,0.12)", description: "Sin venta ni asignación activa." };
    }
    if (state === "replaced") {
        return { label: "REEMPLAZADO", color: "#f59e0b", background: "rgba(245,158,11,0.12)", description: "Salió por reemplazo; ya no tiene una suscripción activa." };
    }
    if (state === "occupied" || state === "assigned") {
        return {
            label: "OCUPADO",
            color: "#0da6f2",
            background: "rgba(13,166,242,0.12)",
            description: profile.replacements_in > 0 ? "Tiene suscripción activa y entró por reemplazo." : "Tiene una suscripción activa.",
        };
    }
    if (state === "sold") {
        return { label: "VENDIDO", color: "#8b5cf6", background: "rgba(139,92,246,0.12)", description: "Marcado como vendido; revisa su historial antes de reutilizarlo." };
    }
    return { label: "REVISAR", color: "#fbbf24", background: "rgba(245,158,11,0.12)", description: "Estado que requiere revisión." };
}

function AccountProfilesSummary({ account, profiles = [] }) {
    const [showHistory, setShowHistory] = useState(false);
    if (!profiles.length) return null;

    const { latest, history } = splitProfileHistory(profiles);
    const counts = latest.reduce((result, profile) => {
        const state = getProfileState(profile).label;
        result[state] = (result[state] || 0) + 1;
        return result;
    }, {});
    const occupied = counts.OCUPADO || 0;
    const replaced = counts.REEMPLAZADO || 0;
    const available = counts.LIBRE || 0;
    const selectedProfile = profiles.find((profile) => String(profile.id) === String(account?.id));
    const selectedIsLatest = latest.some((profile) => String(profile.id) === String(account?.id));
    const otherStates = [
        [counts.VENDIDO || 0, "vendidos"],
        [counts.REVISAR || 0, "por revisar"],
    ].filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`);
    const summary = [
        `${occupied} ocupado${occupied === 1 ? "" : "s"}`,
        `${available} libre${available === 1 ? "" : "s"}`,
        `${replaced} reemplazado${replaced === 1 ? "" : "s"}`,
        ...otherStates,
    ].join(" · ");
    const historyId = `inventory-profile-history-${account?.id || "account"}`;

    const renderProfile = (profile) => {
        const profileState = getProfileState(profile);
        return (
            <div key={profile.id} style={{ minWidth: 0, padding: "9px 0", borderBottom: "1px solid var(--stroke2)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 900 }}>Perfil {profile.profile_number ?? "—"}</div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        {String(profile.id) === String(account?.id) && <span style={{ color: "#a78bfa", fontSize: 10, fontWeight: 800, whiteSpace: "nowrap" }}>Fila consultada</span>}
                        <span style={{ color: profileState.color, fontSize: 10, fontWeight: 900, whiteSpace: "nowrap" }}>{profileState.label}</span>
                    </div>
                </div>
                <div style={{ marginTop: 4, color: "var(--muted)", fontSize: 11, lineHeight: 1.4 }}>{profileState.description}</div>
                {(profile.assigned_user_email || profile.expires_at) && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "3px 12px", marginTop: 5, color: "var(--muted)", fontSize: 10 }}>
                        {profile.assigned_user_email && <span style={{ overflowWrap: "anywhere" }}>Asignado a: {profile.assigned_user_email}</span>}
                        {profile.expires_at && <span>Expira: {formatBogotaDate(profile.expires_at)}</span>}
                    </div>
                )}
            </div>
        );
    };

    return (
        <div style={{ gridColumn: "1 / -1", minWidth: 0, marginBottom: 2, paddingBottom: 12, borderBottom: "1px solid var(--stroke2)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                <div>
                    <div style={{ fontSize: 11, color: "var(--muted)", textTransform: "uppercase", fontWeight: 900 }}>Perfiles más recientes</div>
                    <div style={{ marginTop: 6, color: "var(--text)", fontSize: 14, lineHeight: 1.5, fontWeight: 800 }}>
                        {latest.length} perfil{latest.length === 1 ? "" : "es"}: {summary}.
                    </div>
                    <div style={{ marginTop: 4, color: "var(--muted)", fontSize: 12 }}>Se prioriza la versión con suscripción activa; si no la hay, se muestra la última actualizada.</div>
                </div>
                {history.length > 0 && (
                    <button
                        type="button"
                        className="btn-ghost"
                        aria-expanded={showHistory}
                        aria-controls={historyId}
                        onClick={() => setShowHistory((visible) => !visible)}
                        style={{ display: "inline-flex", alignItems: "center", gap: 7, padding: "7px 10px", fontSize: 12, whiteSpace: "nowrap" }}
                    >
                        {showHistory ? "Ocultar historial" : `Historial anterior (${history.length})`}
                        <ChevronDown size={14} style={{ transform: showHistory ? "rotate(180deg)" : "none", transition: "transform 140ms ease" }} />
                    </button>
                )}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", columnGap: 18, marginTop: 8 }}>
                {latest.map(renderProfile)}
            </div>

            {selectedProfile && !selectedIsLatest && (
                <div style={{ marginTop: 6, color: "var(--muted)", fontSize: 11 }}>
                    La fila consultada es una versión anterior del Perfil {selectedProfile.profile_number ?? "—"}; está en el historial.
                </div>
            )}

            <div id={historyId} hidden={!showHistory} style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid var(--stroke2)" }}>
                {showHistory && (
                    <>
                        <div style={{ marginBottom: 4, color: "var(--muted)", fontSize: 11, fontWeight: 800 }}>Versiones anteriores</div>
                        <div style={{ maxHeight: 230, overflowY: "auto", paddingRight: 6 }}>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", columnGap: 18 }}>
                                {history.map(renderProfile)}
                            </div>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}

function accountReference(id, email, fallback = "Cuenta sin identificar") {
    const accountId = id ? `Cuenta #${id}` : fallback;
    return email ? `${accountId} · ${email}` : accountId;
}

function getReplacementRelations(accountId, replacements = []) {
    const currentId = String(accountId);
    return {
        incoming: replacements.find((row) => String(row.new_account_id) === currentId) || null,
        outgoing: replacements.find((row) => String(row.old_account_id) === currentId) || null,
    };
}

function AccountLineage({ account, replacements = [] }) {
    const { incoming, outgoing } = getReplacementRelations(account?.id, replacements);
    const hasRelations = !!incoming || !!outgoing;
    const nodes = [
        ...(incoming ? [{
            key: `old-${incoming.id}`,
            tone: "#f59e0b",
            label: "Cuenta anterior",
            value: accountReference(incoming.old_account_id, incoming.old_account_email),
            description: "La cuenta que estaba asignada antes.",
        }] : []),
        {
            key: "current",
            tone: "#10b981",
            label: "Cuenta actual",
            value: accountReference(account?.id, account?.email),
            description: incoming ? "Entró para ocupar el lugar de la cuenta anterior." : "Cuenta que estás consultando.",
        },
        ...(outgoing ? [{
            key: `new-${outgoing.id}`,
            tone: "#0da6f2",
            label: "Cuenta que la reemplazó",
            value: accountReference(outgoing.new_account_id, outgoing.new_account_email, "Cuenta nueva"),
            description: "Tomó esta suscripción después.",
        }] : []),
    ];

    return (
        <div style={{ marginBottom: 16, background: "rgba(13,166,242,0.06)", border: "1px solid rgba(13,166,242,0.2)", borderRadius: 14, padding: "14px 16px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
                <div>
                    <div style={{ fontSize: 11, color: "#0da6f2", textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 800 }}>Árbol de cuentas</div>
                    <div style={{ marginTop: 5, fontSize: 13, color: "var(--text)", fontWeight: 600 }}>
                        {hasRelations ? "Así pasó la suscripción de una cuenta a otra." : "Esta cuenta no tiene reemplazos registrados."}
                    </div>
                </div>
                <span style={{ fontSize: 11, color: "var(--muted)", fontWeight: 700 }}>origen → cuenta actual → siguiente</span>
            </div>

            <div style={{ display: "flex", alignItems: "stretch", gap: 8, marginTop: 14, flexWrap: "wrap" }}>
                {nodes.map((node, index) => (
                    <div key={node.key} style={{ display: "flex", alignItems: "center", gap: 8, flex: "1 1 190px", minWidth: 0 }}>
                        <div style={{ flex: 1, minWidth: 0, padding: "11px 12px", borderRadius: 12, background: "rgba(255,255,255,0.04)", border: `1px solid ${node.tone}55` }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 7, color: node.tone, fontSize: 11, fontWeight: 800, textTransform: "uppercase", letterSpacing: "0.35px" }}>
                                <span style={{ width: 8, height: 8, borderRadius: 999, background: node.tone, boxShadow: `0 0 0 3px ${node.tone}22`, flex: "0 0 auto" }} />
                                {node.label}
                            </div>
                            <div style={{ marginTop: 8, color: "var(--text)", fontSize: 13, fontWeight: 800, overflowWrap: "anywhere" }}>{node.value}</div>
                            <div style={{ marginTop: 4, color: "var(--muted)", fontSize: 11, lineHeight: 1.4 }}>{node.description}</div>
                        </div>
                        {index < nodes.length - 1 && <div aria-hidden="true" style={{ color: "var(--muted)", fontSize: 20, fontWeight: 800 }}>→</div>}
                    </div>
                ))}
            </div>

            {!hasRelations && (
                <div style={{ marginTop: 10, color: "var(--muted)", fontSize: 12 }}>Si aparece un reemplazo, aquí se mostrará qué cuenta salió y cuál entró.</div>
            )}
        </div>
    );
}

function LifecycleGlossary({ account, detail, incoming, outgoing }) {
    const sale = detail?.lastSubscription;
    let summary = "Esta cuenta todavía no tiene una venta o reemplazo registrado.";
    if (incoming && outgoing) {
        summary = `Esta cuenta entró para reemplazar a la cuenta #${incoming.old_account_id || "anterior"} y después fue reemplazada por la cuenta #${outgoing.new_account_id || "siguiente"}.`;
    } else if (incoming) {
        summary = `Esta cuenta entró como reemplazo de la cuenta #${incoming.old_account_id || "anterior"}. No significa que sea una venta nueva: tomó el lugar de esa cuenta en la misma suscripción.`;
    } else if (outgoing) {
        summary = `Esta cuenta salió por reemplazo: la cuenta #${outgoing.new_account_id || "siguiente"} tomó su lugar en la suscripción.`;
    } else if (sale) {
        summary = `Esta cuenta quedó asociada a ${sale.order_code || (sale.order_id ? `la orden #${sale.order_id}` : "una venta registrada")}.`;
    }

    const terms = [
        ["Venta", "La compra o suscripción que vinculó una cuenta con un cliente. Puede aparecer aunque después la cuenta sea reemplazada."],
        ["Vendida", "Estado de inventario que indica que la cuenta ya fue vinculada a una venta. No significa por sí solo que haya sido reemplazada."],
        ["Entró por reemplazo", "Esta cuenta tomó el lugar de otra para conservar la misma suscripción. Es el enlace hacia atrás en el árbol."],
        ["Salió por reemplazo", "Otra cuenta tomó el lugar de esta. Es el enlace hacia adelante en el árbol."],
        ["Asignada", "La cuenta está actualmente vinculada a una suscripción o comprador; no describe si llegó por venta o por reemplazo."],
    ];

    return (
        <>
            <div style={{ marginBottom: 16, background: "rgba(16,185,129,0.08)", border: "1px solid rgba(16,185,129,0.22)", borderRadius: 14, padding: "12px 14px" }}>
                <div style={{ fontSize: 11, color: "#10b981", textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 800 }}>Qué pasó con esta cuenta</div>
                <div style={{ marginTop: 6, color: "var(--text)", fontSize: 13, lineHeight: 1.5, fontWeight: 600 }}>{summary}</div>
            </div>

            <AccountLineage account={account} replacements={detail?.replacements || []} />

            <details open style={{ marginBottom: 16, border: "1px solid var(--stroke2)", borderRadius: 14, background: "rgba(255,255,255,0.025)" }}>
                <summary style={{ cursor: "pointer", padding: "12px 14px", color: "var(--text)", fontSize: 13, fontWeight: 800 }}>Glosario: cómo leer los estados</summary>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 10, padding: "0 14px 14px" }}>
                    {terms.map(([term, explanation]) => (
                        <div key={term} style={{ padding: "10px 11px", borderRadius: 10, background: "rgba(255,255,255,0.035)" }}>
                            <div style={{ color: "var(--text)", fontSize: 12, fontWeight: 800 }}>{term}</div>
                            <div style={{ marginTop: 4, color: "var(--muted)", fontSize: 11, lineHeight: 1.45 }}>{explanation}</div>
                        </div>
                    ))}
                </div>
            </details>
        </>
    );
}

function InventoryTimelineItem({ entry }) {
    const titleColor = entry.type === "replacement_in" ? "#10b981" : entry.type === "replacement_out" ? "#f59e0b" : "#0da6f2";
    return (
        <div style={{ display: "grid", gridTemplateColumns: "14px 1fr", gap: 12 }}>
            <div style={{ display: "flex", justifyContent: "center" }}>
                <div style={{ width: 10, height: 10, borderRadius: 999, marginTop: 6, background: titleColor, boxShadow: `0 0 0 4px ${titleColor}22` }} />
            </div>
            <div style={{ paddingBottom: 12, borderBottom: "1px solid var(--stroke2)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                    <div style={{ fontSize: 14, fontWeight: 800, color: titleColor }}>{entry.title}</div>
                    <div style={{ fontSize: 12, color: "var(--muted)" }}>{formatBogotaDate(entry.created_at)}</div>
                </div>
                <div style={{ marginTop: 4, fontSize: 13, color: "var(--text)", fontWeight: 600 }}>{entry.subtitle || "—"}</div>
                {entry.type === "subscription" && <div style={{ marginTop: 4, fontSize: 12, color: "var(--muted)" }}>Movimiento de venta o suscripción.</div>}
                {entry.type === "replacement_in" && <div style={{ marginTop: 4, fontSize: 12, color: "var(--muted)" }}>Esta cuenta tomó el lugar de la cuenta indicada.</div>}
                {entry.type === "replacement_out" && <div style={{ marginTop: 4, fontSize: 12, color: "var(--muted)" }}>La cuenta indicada tomó el lugar de esta cuenta.</div>}
                {!!entry.meta && <div style={{ marginTop: 4, fontSize: 12, color: "var(--muted)" }}>{entry.meta}</div>}
                {!!entry.expires_at && <div style={{ marginTop: 4, fontSize: 12, color: "var(--muted)" }}>Expira: {formatBogotaDate(entry.expires_at)}</div>}
                {!!entry.admin_email && <div style={{ marginTop: 4, fontSize: 12, color: "var(--muted)" }}>Admin: {entry.admin_email}</div>}
            </div>
        </div>
    );
}

export default function InventoryRow({ it, detail, detailLoading, detailError, idx, saving, onOpenDetail, onUpdate, onEdit, onSell, onSupport }) {
    const [show, setShow] = useState(false);

    useEffect(() => {
        if (show) onOpenDetail?.();
    }, [show, onOpenDetail]);

    const replacementRelations = getReplacementRelations(detail?.account?.id || it.id, detail?.replacements || []);

    const accountState = getAccountState(it);
    const badgeBg = accountState.background;
    const badgeColor = accountState.color;
    const badgeText = accountState.label;

    return (
        <>
            <motion.tr
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: idx * 0.02 }}
                style={{ borderBottom: "1px solid var(--stroke2)", background: idx % 2 === 0 ? "transparent" : "rgba(255,255,255,0.015)" }}
                onMouseEnter={e => e.currentTarget.style.background = "rgba(13,166,242,0.05)"}
                onMouseLeave={e => e.currentTarget.style.background = idx % 2 === 0 ? "transparent" : "rgba(255,255,255,0.015)"}
            >
                <td style={{ padding: "14px 16px", fontFamily: "monospace", fontSize: 12, color: "var(--muted)" }}>#{it.id}</td>
                <td style={{ padding: "14px 16px", fontWeight: 600 }}>
                    <div>{it.platform_name}</div>
                    {it.sale_priority && (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 4, marginTop: 5, padding: "3px 7px", borderRadius: 6, background: "rgba(245,158,11,.12)", border: "1px solid rgba(245,158,11,.3)", color: "#fbbf24", fontSize: 10, fontWeight: 800, whiteSpace: "nowrap" }}>
                            <Star size={11} fill="currentColor" /> Prioridad de venta
                        </span>
                    )}
                    {it.strbx_provider_reported && (
                        <span style={{ display: "inline-flex", marginTop: 5, padding: "3px 7px", borderRadius: 6, background: "rgba(245,158,11,.12)", border: "1px solid rgba(245,158,11,.3)", color: "#fbbf24", fontSize: 10, fontWeight: 800, whiteSpace: "nowrap" }}>
                            Incidencia reportada
                        </span>
                    )}
                </td>
                <td style={{ padding: "14px 16px", fontWeight: 500 }}>{it.email}</td>
                <td style={{ padding: "14px 16px" }}>
                    <span style={{ background: badgeBg, color: badgeColor, padding: "4px 10px", borderRadius: 20, fontSize: 11, fontWeight: 800, border: `1px solid ${badgeColor}40`, display: "inline-flex", alignItems: "center", whiteSpace: "nowrap" }}>
                        {badgeText}
                    </span>
                </td>
                <td style={{ padding: "14px 16px", fontFamily: "monospace", fontSize: 12, color: "var(--text)" }}>
                    {it.sale_id ? `#${it.sale_id}` : ""}
                </td>
                <td style={{ padding: "14px 16px", color: "var(--muted)", maxWidth: 150, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={it.assigned_user_email}>
                    {it.assigned_user_email || "—"}
                </td>
                <td style={{ padding: "14px 16px", fontSize: 12, color: "var(--muted)" }}>
                    {formatBogotaDate(it.display_expires_at || it.expires_at)}
                </td>
                <td style={{ padding: "14px 16px" }}>
                    <div className="inventory-row-actions">
                        <button className="btn-ghost inventory-row-action inventory-row-action--sell" disabled={saving} onClick={onSell}>
                            <DollarSign size={13} aria-hidden="true" /> Vender
                        </button>
                        <button className="btn-ghost inventory-row-action inventory-row-action--support" disabled={saving || !it.sale_id} onClick={onSupport} title={it.sale_id ? "Generar soporte" : "Sin venta activa"}>
                            <Headphones size={13} aria-hidden="true" />
                            Soporte
                        </button>
                        <button className={`btn-ghost inventory-row-action${show ? " inventory-row-action--active" : ""}`} disabled={saving} onClick={() => setShow((s) => !s)}>
                            {show ? <Check size={13} aria-hidden="true" /> : <KeyRound size={13} aria-hidden="true" />}
                            {show ? "Ocultar" : "Credenciales"}
                        </button>
                        <button className="btn-ghost inventory-row-action inventory-row-action--edit" disabled={saving} onClick={onEdit}>
                            <Pencil size={13} aria-hidden="true" />
                            Editar
                        </button>
                        <button
                            className={`btn-ghost inventory-row-action inventory-row-action--icon${it.sale_priority ? " inventory-row-action--priority" : ""}`}
                            type="button"
                            disabled={saving}
                            onClick={() => onUpdate({ sale_priority: !it.sale_priority })}
                            aria-label={it.sale_priority ? "Quitar prioridad de venta" : "Priorizar cuenta en ventas automáticas"}
                            aria-pressed={Boolean(it.sale_priority)}
                            title={it.sale_priority ? "Quitar prioridad de venta" : "Priorizar primero en ventas automáticas"}
                        >
                            <Star size={14} fill={it.sale_priority ? "currentColor" : "none"} />
                        </button>
                        <button className="btn-ghost inventory-row-action inventory-row-action--icon inventory-row-action--available" disabled={saving} onClick={() => onUpdate({ status: "available" })} title="Marcar disponible" aria-label="Marcar disponible">
                            <Check size={14} aria-hidden="true" />
                        </button>
                        <button className="btn-ghost inventory-row-action inventory-row-action--icon inventory-row-action--inactive" disabled={saving} onClick={() => onUpdate({ status: "inactive" })} title="Marcar inactiva" aria-label="Marcar inactiva">
                            <CirclePause size={14} aria-hidden="true" />
                        </button>
                        <button className="btn-ghost inventory-row-action inventory-row-action--icon inventory-row-action--down" disabled={saving} onClick={() => onUpdate({ status: "down" })} title="Marcar caída" aria-label="Marcar caída">
                            <AlertTriangle size={14} aria-hidden="true" />
                        </button>
                        <button
                            className="btn-ghost inventory-row-action inventory-row-action--release"
                            disabled={saving}
                            onClick={() => onUpdate({ reset_assign: true })}
                            title="Liberar cuenta"
                        >
                            <Unlock size={13} aria-hidden="true" />
                            Liberar
                        </button>
                    </div>
                </td>
            </motion.tr>
            <AnimatePresence>
                {show && (
                    <motion.tr initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
                        <td colSpan={8} className="inventory-detail-cell" style={{ padding: 0 }}>
                            <div className="inventory-detail-wrap" style={{ padding: "18px 20px 0", background: "linear-gradient(180deg, rgba(13,166,242,0.07), rgba(13,166,242,0.03))" }}>
                                <div className="inventory-detail-card" style={{ background: "linear-gradient(180deg, rgba(255,255,255,0.07), rgba(255,255,255,0.025))", border: "1px solid var(--stroke2)", borderRadius: 20, overflow: "hidden" }}>
                                    <div style={{ padding: "18px 18px 16px", borderBottom: "1px solid var(--stroke2)", display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
                                        <div>
                                            <div style={{ fontSize: 11, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.6px", fontWeight: 800 }}>Tarjeta de cuenta</div>
                                            <div style={{ marginTop: 6, fontSize: 20, fontWeight: 900, color: "var(--text)" }}>#{it.id} · {it.platform_name}</div>
                                            <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap" }}>
                                                <MiniPill label={`Venta ${it.sale_id ? `#${it.sale_id}` : "sin ID"}`} tone="accent" />
                                                <MiniPill label={`Expira ${formatBogotaDate(it.display_expires_at || it.expires_at)}`} tone="warning" />
                                                <MiniPill label={it.assigned_user_email || "Sin asignar"} />
                                                {it.is_replacement && <MiniPill label="Historial: entró por reemplazo" tone="warning" />}
                                            </div>
                                        </div>
                                        <span style={{ background: badgeBg, color: badgeColor, padding: "7px 14px", borderRadius: 999, fontSize: 12, fontWeight: 800, border: `1px solid ${badgeColor}40`, whiteSpace: "nowrap" }}>
                                            {badgeText}
                                        </span>
                                    </div>

                                    <div className="inventory-detail-grid" style={{ padding: 18, gap: 24, alignItems: "start" }}>
                                        <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                                            <AccountCurrentState account={detail?.account || it} detail={detail} />
                                        </div>
                                        {!isYoutubeChannelAccount(it) && <AccountProfilesSummary account={detail?.account || it} profiles={detail?.profiles || []} />}
                                        <div className="inventory-detail-column" style={{ minWidth: 0 }}>
                                            <div style={{ fontSize: 12, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 700, marginBottom: 14 }}>Datos de la cuenta</div>
                                            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(155px, 1fr))", gap: 10 }}>
                                                <DetailStat label="Correo" value={it.email} />
                                                <DetailStat label="Contraseña" value={it.password} mono />
                                                {it.two_factor_secret ? <DetailStat label="2FA" value={it.two_factor_secret} mono tone="accent" /> : null}
                                                <DetailStat label="Pin" value={it.pin} mono />
                                                {it.youtube_channel_name ? <DetailStat label="Canal de YouTube" value={it.youtube_channel_name} /> : null}
                                                {!isYoutubeChannelAccount(it) ? <DetailStat label="Perfil" value={it.profile_number ?? "—"} /> : null}
                                                <DetailStat label="Costo unitario" value={Number(it.unit_cost || 0) > 0 ? `$${Number(it.unit_cost).toLocaleString("es-CO", { maximumFractionDigits: 2 })} COP` : "Sin costo"} tone="warning" />
                                                <DetailStat label="ID venta" value={it.sale_id ? `#${it.sale_id}` : "—"} mono tone="accent" />
                                                <DetailStat label="Asignada a" value={it.assigned_user_email || "—"} />
                                                <DetailStat label="Expiración" value={formatBogotaDate(it.display_expires_at || it.expires_at)} tone="warning" />
                                                <DetailStat label="Orden actual" value={detail?.account?.current_order_code || (detail?.account?.current_order_id ? `#${detail.account.current_order_id}` : "—")} />
                                                <DetailStat label="Creada" value={formatBogotaDate(detail?.account?.created_at || it.created_at)} />
                                                <DetailStat label="Actualizada" value={formatBogotaDate(detail?.account?.updated_at || it.updated_at)} />
                                                <DetailStat label="Asignada desde" value={formatBogotaDate(detail?.account?.assigned_at || it.assigned_at)} />
                                                <DetailStat label="Estado técnico" value={detail?.account?.status || it.status || "—"} />
                                            </div>

                                            {(it.is_replacement || it.replaced_from_account_id || it.replaced_from_account_email) && (
                                                <div style={{ marginTop: 14, background: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.22)", borderRadius: 14, padding: "12px 14px" }}>
                                                    <div style={{ fontSize: 11, color: "#f59e0b", textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 800 }}>Origen del reemplazo</div>
                                                    <div style={{ marginTop: 6, fontSize: 14, color: "var(--text)", fontWeight: 700 }}>
                                                        {it.replaced_from_account_id ? `Cuenta #${it.replaced_from_account_id}` : "Cuenta anterior"}
                                                    </div>
                                                    <div style={{ marginTop: 4, fontSize: 13, color: "var(--muted)", wordBreak: "break-word" }}>
                                                        {it.replaced_from_account_email || "Sin correo anterior registrado"}
                                                    </div>
                                                </div>
                                            )}
                                        </div>

                                        <div className="inventory-detail-column" style={{ minWidth: 0 }}>
                                            <div style={{ fontSize: 12, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 700, marginBottom: 14 }}>Historial y trazabilidad</div>
                                            {detailLoading ? (
                                                <div style={{ padding: "24px 0", textAlign: "center", color: "var(--muted)" }}>Cargando historial...</div>
                                            ) : detailError ? (
                                                <div style={{ background: "rgba(239,68,68,0.1)", border: "1px solid rgba(239,68,68,0.3)", color: "#ef4444", borderRadius: 14, padding: "14px 16px" }}>
                                                    {detailError}
                                                </div>
                                            ) : (
                                                <>
                                                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 16 }}>
                                                        <DetailStat label="Última orden" value={detail?.lastSubscription?.order_code || (detail?.lastSubscription?.order_id ? `#${detail.lastSubscription.order_id}` : "—")} tone="accent" />
                                                        <DetailStat label="Último comprador" value={detail?.lastSubscription?.buyer_email || detail?.lastSubscription?.buyer_name || "—"} />
                                                        <DetailStat label="Suscripciones" value={detail?.subscriptions?.length ? String(detail.subscriptions.length) : "0"} />
                                                        <DetailStat label="Movimientos de reemplazo" value={detail?.replacements?.length ? String(detail.replacements.length) : "0"} />
                                                    </div>

                                                    <LifecycleGlossary
                                                        account={detail?.account || it}
                                                        detail={detail}
                                                        incoming={replacementRelations.incoming}
                                                        outgoing={replacementRelations.outgoing}
                                                    />

                                                    {!!detail?.replacements?.[0] && (
                                                        <div style={{ marginBottom: 16, background: "rgba(13,166,242,0.08)", border: "1px solid rgba(13,166,242,0.22)", borderRadius: 14, padding: "12px 14px" }}>
                                                            <div style={{ fontSize: 11, color: "#0da6f2", textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 800 }}>Último reemplazo</div>
                                                            <div style={{ marginTop: 6, fontSize: 14, color: "var(--text)", fontWeight: 700 }}>
                                                                {detail.replacements[0].direction === "incoming" ? "Entró para reemplazar a la cuenta anterior" : "Salió porque otra cuenta tomó su lugar"}
                                                            </div>
                                                            <div style={{ marginTop: 4, fontSize: 13, color: "var(--muted)", wordBreak: "break-word" }}>
                                                                {detail.replacements[0].direction === "incoming"
                                                                    ? `${detail.replacements[0].old_account_id ? `Cuenta #${detail.replacements[0].old_account_id}` : "Cuenta anterior"}${detail.replacements[0].old_account_email ? ` · ${detail.replacements[0].old_account_email}` : ""}`
                                                                    : `${detail.replacements[0].new_account_id ? `Cuenta #${detail.replacements[0].new_account_id}` : "Cuenta nueva"}${detail.replacements[0].new_account_email ? ` · ${detail.replacements[0].new_account_email}` : ""}`}
                                                            </div>
                                                        </div>
                                                    )}

                                                    <div style={{ display: "flex", flexDirection: "column", gap: 12, maxHeight: 420, overflowY: "auto", paddingRight: 4 }}>
                                                        {(detail?.timeline?.length ? detail.timeline : [{
                                                            type: "empty",
                                                            created_at: null,
                                                            title: "Sin historial registrado",
                                                            subtitle: "Esta cuenta no tiene movimientos auditados todavía.",
                                                            meta: "",
                                                        }]).map((entry, index) => (
                                                            <InventoryTimelineItem key={`${entry.type}-${entry.created_at || index}-${index}`} entry={entry} />
                                                        ))}
                                                    </div>
                                                </>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            </div>
                            <div style={{ display: "none" }}>
                                <div style={{ fontSize: 12, color: "var(--muted)", display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ textTransform: "uppercase", fontWeight: 700, letterSpacing: "0.5px" }}>Email</span>
                                    <span style={{ color: "var(--text)", fontWeight: 600, fontSize: 13, background: "var(--bg0)", padding: "4px 8px", borderRadius: 6, userSelect: "all" }}>{it.email}</span>
                                </div>
                                <div style={{ fontSize: 12, color: "var(--muted)", display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ textTransform: "uppercase", fontWeight: 700, letterSpacing: "0.5px" }}>Contraseña</span>
                                    <span style={{ color: "var(--text)", fontWeight: 600, fontSize: 13, background: "var(--bg0)", padding: "4px 8px", borderRadius: 6, userSelect: "all", fontFamily: "monospace" }}>{it.password || "—"}</span>
                                </div>
                                <div style={{ fontSize: 12, color: "var(--muted)", display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ textTransform: "uppercase", fontWeight: 700, letterSpacing: "0.5px" }}>Perfil / Pantalla</span>
                                    <span style={{ color: "var(--text)", fontWeight: 800, fontSize: 13, background: "var(--bg0)", padding: "4px 12px", borderRadius: 6, textAlign: "center" }}>{it.profile_number ?? "—"}</span>
                                </div>
                                <div style={{ fontSize: 12, color: "var(--muted)", display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ textTransform: "uppercase", fontWeight: 700, letterSpacing: "0.5px" }}>Pin Control</span>
                                    <span style={{ color: "var(--text)", fontWeight: 800, fontSize: 13, background: "var(--bg0)", padding: "4px 12px", borderRadius: 6, textAlign: "center", fontFamily: "monospace" }}>{it.pin ?? "—"}</span>
                                </div>
                                {it.is_replacement && (
                                    <div style={{ fontSize: 12, color: "var(--muted)", display: "flex", flexDirection: "column", gap: 4 }}>
                                        <span style={{ textTransform: "uppercase", fontWeight: 700, letterSpacing: "0.5px" }}>Viene de reemplazo</span>
                                        <span style={{ color: "var(--text)", fontWeight: 600, fontSize: 13, background: "var(--bg0)", padding: "4px 8px", borderRadius: 6 }}>
                                            {it.replaced_from_account_id ? `Cuenta #${it.replaced_from_account_id}` : "Cuenta anterior"}
                                            {it.replaced_from_account_email ? ` · ${it.replaced_from_account_email}` : ""}
                                        </span>
                                    </div>
                                )}
                                {it.access_url && (
                                    <div style={{ fontSize: 12, color: "var(--muted)", display: "flex", flexDirection: "column", gap: 4 }}>
                                        <span style={{ textTransform: "uppercase", fontWeight: 700, letterSpacing: "0.5px" }}>URL Acceso</span>
                                        <div
                                            title={it.access_url}
                                            style={{
                                                color: "var(--text)",
                                                fontWeight: 600,
                                                fontSize: 13,
                                                background: "var(--bg0)",
                                                padding: "8px 10px",
                                                borderRadius: 8,
                                                border: "1px solid var(--stroke2)",
                                                userSelect: "all",
                                                overflowWrap: "anywhere",
                                                wordBreak: "break-all",
                                                lineHeight: 1.45,
                                            }}
                                        >
                                            {it.access_url}
                                        </div>
                                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                            <a
                                                href={it.access_url}
                                                target="_blank"
                                                rel="noreferrer"
                                                style={{
                                                    color: "var(--accent)",
                                                    fontWeight: 700,
                                                    fontSize: 13,
                                                    background: "rgba(13,166,242,0.12)",
                                                    border: "1px solid rgba(13,166,242,0.25)",
                                                    padding: "6px 10px",
                                                    borderRadius: 8,
                                                    textDecoration: "none",
                                                }}
                                            >
                                                Abrir enlace 🔗
                                            </a>
                                            <button
                                                type="button"
                                                onClick={() => navigator.clipboard.writeText(it.access_url)}
                                                style={{
                                                    color: "var(--text)",
                                                    fontWeight: 700,
                                                    fontSize: 13,
                                                    background: "var(--bg0)",
                                                    border: "1px solid var(--stroke2)",
                                                    padding: "6px 10px",
                                                    borderRadius: 8,
                                                    cursor: "pointer",
                                                }}
                                            >
                                                Copiar link
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                            <div style={{ display: "none" }}>
                                <div style={{ background: "linear-gradient(180deg, rgba(255,255,255,0.05), rgba(255,255,255,0.025))", border: "1px solid var(--stroke2)", borderRadius: 18, padding: 18 }}>
                                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start", marginBottom: 14, flexWrap: "wrap" }}>
                                        <div>
                                            <div style={{ fontSize: 12, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 700 }}>Tarjeta de cuenta</div>
                                            <div style={{ marginTop: 6, fontSize: 18, fontWeight: 900, color: "var(--text)" }}>#{it.id} · {it.platform_name}</div>
                                        </div>
                                        <span style={{ background: badgeBg, color: badgeColor, padding: "6px 12px", borderRadius: 999, fontSize: 12, fontWeight: 800, border: `1px solid ${badgeColor}40` }}>{badgeText}</span>
                                    </div>
                                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
                                        <DetailStat label="Correo" value={it.email} />
                                        <DetailStat label="Contraseña" value={it.password} mono />
                                        {it.two_factor_secret ? <DetailStat label="2FA" value={it.two_factor_secret} mono tone="accent" /> : null}
                                        <DetailStat label="Pin" value={it.pin} mono />
                                        {!isYoutubeChannelAccount(it) ? <DetailStat label="Perfil" value={it.profile_number ?? "—"} /> : null}
                                        <DetailStat label="Costo unitario" value={Number(it.unit_cost || 0) > 0 ? `$${Number(it.unit_cost).toLocaleString("es-CO", { maximumFractionDigits: 2 })} COP` : "Sin costo"} tone="warning" />
                                        <DetailStat label="ID venta" value={it.sale_id ? `#${it.sale_id}` : "—"} mono tone="accent" />
                                        <DetailStat label="Asignada a" value={it.assigned_user_email || "—"} />
                                        <DetailStat label="Expiración" value={formatBogotaDate(it.display_expires_at || it.expires_at)} tone="warning" />
                                        <DetailStat label="Creada" value={formatBogotaDate(detail?.account?.created_at || it.created_at)} />
                                        <DetailStat label="Actualizada" value={formatBogotaDate(detail?.account?.updated_at || it.updated_at)} />
                                    </div>
                                </div>
                                <div style={{ background: "linear-gradient(180deg, rgba(255,255,255,0.05), rgba(255,255,255,0.025))", border: "1px solid var(--stroke2)", borderRadius: 18, padding: 18 }}>
                                    <div style={{ fontSize: 12, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 700, marginBottom: 14 }}>Historial y trazabilidad</div>
                                    {detailLoading ? (
                                        <div style={{ padding: "24px 0", textAlign: "center", color: "var(--muted)" }}>Cargando historial...</div>
                                    ) : detailError ? (
                                        <div style={{ background: "rgba(239,68,68,0.1)", border: "1px solid rgba(239,68,68,0.3)", color: "#ef4444", borderRadius: 14, padding: "14px 16px" }}>
                                            {detailError}
                                        </div>
                                    ) : (
                                        <>
                                            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10, marginBottom: 16 }}>
                                                <DetailStat label="Última orden" value={detail?.lastSubscription?.order_code || (detail?.lastSubscription?.order_id ? `#${detail.lastSubscription.order_id}` : "—")} tone="accent" />
                                                <DetailStat label="Último comprador" value={detail?.lastSubscription?.buyer_email || detail?.lastSubscription?.buyer_name || "—"} />
                                                <DetailStat label="Suscripciones" value={detail?.subscriptions?.length ? String(detail.subscriptions.length) : "0"} />
                                                <DetailStat label="Reemplazos" value={detail?.replacements?.length ? String(detail.replacements.length) : "0"} />
                                            </div>
                                            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                                                {(detail?.timeline?.length ? detail.timeline : [{
                                                    type: "empty",
                                                    created_at: null,
                                                    title: "Sin historial registrado",
                                                    subtitle: "Esta cuenta no tiene movimientos auditados todavía.",
                                                    meta: "",
                                                }]).map((entry, index) => (
                                                    <InventoryTimelineItem key={`${entry.type}-${entry.created_at || index}-${index}`} entry={entry} />
                                                ))}
                                            </div>
                                        </>
                                    )}
                                </div>
                            </div>
                        </td>
                    </motion.tr>
                )}
            </AnimatePresence>
        </>
    );
}
