import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, Boxes, CircleDollarSign, Clock3, Headset, RefreshCw, ShoppingBag, WalletCards } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { apiGet } from "../../api/api.js";
import { currentBogotaDateOnly } from "../../utils/datetime.js";
import "../../styles/admin-overview.css";

const number = (value) => Number(value || 0).toLocaleString("es-CO");
const money = (value) => Number(value || 0).toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });

function shiftDate(dateOnly, days) {
    const [year, month, day] = dateOnly.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function monthLabel(dateOnly) {
    const [year, month, day] = dateOnly.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, day, 12)).toLocaleDateString("es-CO", { month: "long", year: "numeric", timeZone: "UTC" });
}

export default function AdminOverview() {
    const navigate = useNavigate();
    const today = currentBogotaDateOnly();
    const month = today.slice(0, 7);
    const [reloadKey, setReloadKey] = useState(0);
    const [overview, setOverview] = useState({ planning: null, profit: null, counts: null });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    useEffect(() => {
        let active = true;
        async function load() {
            const targetDate = shiftDate(today, 30);
            try {
                const results = await Promise.all([
                    apiGet(`/admin/stock-planning?${new URLSearchParams({ targetDate, historyDays: "30" })}`),
                    apiGet(`/admin/analytics/platform-profit?${new URLSearchParams({ months: month, currency: "COP", global: "true" })}`),
                    apiGet("/admin/sidebar-counts"),
                ]);
                if (!active) return;
                const failed = results.find((result) => !result?.ok);
                if (failed) setError(failed.data?.message || failed.data?.error || "No se pudo actualizar el resumen.");
                else setOverview({ planning: results[0].data, profit: results[1].data, counts: results[2].data });
            } catch {
                if (active) setError("No se pudo actualizar el resumen.");
            } finally {
                if (active) setLoading(false);
            }
        }
        void load();
        return () => { active = false; };
    }, [today, month, reloadKey]);

    function reload() {
        setLoading(true);
        setError("");
        setReloadKey((value) => value + 1);
    }

    const rows = useMemo(() => overview.planning?.rows || [], [overview.planning]);
    const sales = useMemo(() => rows.reduce((sum, row) => ({
        current: sum.current + Number(row.salesTrend?.monthToDateSales || 0),
        previous: sum.previous + Number(row.salesTrend?.previousMonthSales || 0),
    }), { current: 0, previous: 0 }), [rows]);
    const change = sales.current - sales.previous;
    const changePercent = sales.previous ? (change / sales.previous) * 100 : null;
    const stock = Number(overview.planning?.summary?.availableStock ?? rows.reduce((sum, row) => sum + Number(row.availableStock || 0), 0));
    const profit = Number(overview.profit?.totals?.netProfit || 0);
    const counts = overview.counts || {};
    const pending = Number(counts.expirations || 0) + Number(counts.topups || 0) + Number(counts.support || 0);
    const leaders = [...rows].sort((a, b) => Number(b.salesTrend?.monthToDateSales || 0) - Number(a.salesTrend?.monthToDateSales || 0)).slice(0, 7);
    const maxSales = Math.max(1, ...leaders.map((row) => Number(row.salesTrend?.monthToDateSales || 0)));

    return (
        <section className="admin-overview" aria-busy={loading}>
            <div className="admin-overview-toolbar">
                <div>
                    <p className="admin-overview-eyebrow">Resumen operativo</p>
                    <h2>Tu negocio, de un vistazo</h2>
                    <p className="admin-overview-subtitle">Actividad de {monthLabel(today)} y stock proyectado a 30 días.</p>
                </div>
                <button className="admin-overview-refresh" type="button" onClick={reload} disabled={loading} aria-label="Actualizar resumen" title="Actualizar resumen">
                    <RefreshCw size={17} className={loading ? "is-spinning" : ""} />
                    <span>Actualizar</span>
                </button>
            </div>

            {error && <div className="admin-overview-error" role="alert"><AlertTriangle size={17} />{error}<button type="button" onClick={reload}>Reintentar</button></div>}

            <div className="admin-overview-kpis">
                <article className="admin-overview-kpi kpi-sales">
                    <span className="admin-overview-kpi-icon"><ShoppingBag size={18} /></span>
                    <span className="admin-overview-kpi-label">Ventas del mes</span>
                    <strong>{loading && !overview.planning ? "—" : number(sales.current)}</strong>
                    <span className={`admin-overview-delta ${change > 0 ? "positive" : change < 0 ? "negative" : "neutral"}`}>
                        {change > 0 ? <ArrowUpRight size={14} /> : change < 0 ? <ArrowDownRight size={14} /> : null}
                        {change > 0 ? `${number(change)} más` : change < 0 ? `${number(Math.abs(change))} menos` : "Sin cambio"} vs. mes anterior
                        {changePercent !== null ? ` · ${changePercent > 0 ? "+" : ""}${changePercent.toLocaleString("es-CO", { maximumFractionDigits: 1 })}%` : ""}
                    </span>
                </article>
                <article className="admin-overview-kpi kpi-profit">
                    <span className="admin-overview-kpi-icon"><CircleDollarSign size={18} /></span>
                    <span className="admin-overview-kpi-label">Utilidad neta registrada</span>
                    <strong>{loading && !overview.profit ? "—" : money(profit)}</strong>
                    <button type="button" className="admin-overview-inline-link" onClick={() => navigate("/admin/analytics")}>Ver finanzas <ArrowRight size={13} /></button>
                </article>
                <article className="admin-overview-kpi kpi-stock">
                    <span className="admin-overview-kpi-icon"><Boxes size={18} /></span>
                    <span className="admin-overview-kpi-label">Stock vigente en 30 días</span>
                    <strong>{loading && !overview.planning ? "—" : number(stock)}</strong>
                    <button type="button" className="admin-overview-inline-link" onClick={() => navigate("/admin/stock-planning")}>Abrir planeación <ArrowRight size={13} /></button>
                </article>
                <article className="admin-overview-kpi kpi-pending">
                    <span className="admin-overview-kpi-icon"><Clock3 size={18} /></span>
                    <span className="admin-overview-kpi-label">Pendientes de atención</span>
                    <strong>{loading && !overview.counts ? "—" : number(pending)}</strong>
                    <span className="admin-overview-kpi-note">{number(counts.expirations)} vencimientos · {number(counts.topups)} recargas · {number(counts.support)} soporte</span>
                </article>
            </div>

            <div className="admin-overview-content">
                <section className="admin-overview-panel admin-overview-platforms">
                    <div className="admin-overview-panel-head">
                        <div><h3>Movimiento por plataforma</h3><p>Ventas del mes y comparación con el anterior</p></div>
                        <button type="button" className="admin-overview-panel-link" onClick={() => navigate("/admin/stock-planning")}>Ver análisis <ArrowRight size={14} /></button>
                    </div>
                    {leaders.length ? <div className="admin-overview-platform-list">
                        {leaders.map((row) => {
                            const current = Number(row.salesTrend?.monthToDateSales || 0);
                            const previous = Number(row.salesTrend?.previousMonthSales || 0);
                            const delta = current - previous;
                            return <div className="admin-overview-platform" key={row.platformId}>
                                <div className="admin-overview-platform-title"><strong>{row.platformName}</strong><span>{number(current)} ventas</span></div>
                                <div className="admin-overview-bar-track"><span style={{ width: `${Math.max(current ? 4 : 0, Math.round(current / maxSales * 100))}%` }} /></div>
                                <div className="admin-overview-platform-meta"><span>Stock vigente: <b>{number(row.availableStock)}</b></span><span className={delta > 0 ? "positive" : delta < 0 ? "negative" : "neutral"}>{delta > 0 ? `+${number(delta)}` : number(delta)} vs. anterior</span></div>
                            </div>;
                        })}
                    </div> : <div className="admin-overview-empty">{loading ? "Cargando plataformas…" : "Sin ventas para mostrar en el periodo."}</div>}
                </section>

                <section className="admin-overview-panel admin-overview-actions">
                    <div className="admin-overview-panel-head"><div><h3>Atención prioritaria</h3><p>Accesos a lo que necesita revisión</p></div></div>
                    <button type="button" onClick={() => navigate("/admin/expirations")}><span className="action-icon amber"><Clock3 size={16} /></span><span><b>Vencimientos</b><small>Suscripciones por atender</small></span><strong>{number(counts.expirations)}</strong><ArrowRight size={15} /></button>
                    <button type="button" onClick={() => navigate("/admin/topups")}><span className="action-icon blue"><WalletCards size={16} /></span><span><b>Recargas</b><small>Comprobantes pendientes</small></span><strong>{number(counts.topups)}</strong><ArrowRight size={15} /></button>
                    <button type="button" onClick={() => navigate("/admin/support")}><span className="action-icon green"><Headset size={16} /></span><span><b>Soporte</b><small>Casos abiertos o en proceso</small></span><strong>{number(counts.support)}</strong><ArrowRight size={15} /></button>
                    <button type="button" onClick={() => navigate("/admin/stock-notify")}><span className="action-icon violet"><AlertTriangle size={16} /></span><span><b>Interés sin stock</b><small>Clientes esperando disponibilidad</small></span><strong>{number(counts.stock)}</strong><ArrowRight size={15} /></button>
                </section>
            </div>

            <div className="admin-overview-footer">
                <span>Estimaciones de stock calculadas con la planeación vigente; las ventas del mes son datos registrados.</span>
                <button type="button" onClick={() => navigate("/admin/providers")}>Administrar proveedores <ArrowRight size={14} /></button>
            </div>
        </section>
    );
}
