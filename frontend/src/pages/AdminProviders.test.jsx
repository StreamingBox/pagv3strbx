import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../api/api.js";
import { loadXlsx } from "../utils/loadXlsx.js";
import AdminProviders from "./AdminProviders.jsx";

vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../context/AuthContext.jsx", () => ({ useAuth: () => ({ user: { id: 1, name: "Admin" }, setUser: vi.fn() }) }));
vi.mock("../components/admin/AdminSidebar.jsx", () => ({ default: () => <aside /> }));
vi.mock("../api/api.js", () => ({ apiFetch: vi.fn(), apiLogout: vi.fn() }));
vi.mock("../utils/loadXlsx.js", () => ({ loadXlsx: vi.fn() }));
vi.mock("animejs/scope", () => ({ createScope: () => ({ add: () => ({ revert: vi.fn() }) }) }));

const accounts = Array.from({ length: 12 }, (_, index) => ({
    id: index + 1, providerId: 1, providerName: "Proveedor A", platformId: 18,
    platformName: "Netflix Internacional", accountEmail: `account${index + 1}@example.com`,
    purchaseDate: "2026-09-01", expiresAt: index < 2 ? "2000-01-01" : "2099-01-01",
    cardRenewalDate: index === 11 ? "2000-01-02" : "2099-01-02", amount: 32723,
    currency: "COP", status: index === 0 ? "inactive" : "active",
    historyIds: [index + 1], historyTotal: 1, historySequence: 1,
    providerReportedAt: index === 11 ? "2026-09-30" : null,
}));

async function loadedPage() {
    render(<AdminProviders />);
    await screen.findByRole("button", { name: "Editar cuenta 12" });
    return screen.getByRole("button", { name: "Exportar todas" }).closest("section");
}

function dateWithOffset(days) {
    const date = new Date();
    date.setDate(date.getDate() + days);
    const offset = date.getTimezoneOffset() * 60000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

describe("saved provider account interface", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        apiFetch.mockImplementation(async (path) => ({
            ok: true,
            data: path === "/admin/providers" ? [{ id: 1, name: "Proveedor A", isActive: 1 }]
                : path === "/admin/provider-platforms" ? [{ id: 18, name: "Netflix Internacional" }]
                    : accounts,
        }));
    });

    it("keeps card renewal dates, reports, history and locale amounts visible", async () => {
        const section = await loadedPage();
        expect(within(section).getByRole("columnheader", { name: "Renovación tarjeta" })).toBeInTheDocument();
        expect(within(section).getByRole("columnheader", { name: "Histórico" })).toBeInTheDocument();
        expect(within(section).getByText("02/01/2000")).toBeInTheDocument();
        expect(within(section).getByText("Reportada")).toBeInTheDocument();
        expect(within(section).getAllByText("32.723 COP")).toHaveLength(10);
        expect(screen.getByText("Fecha renovación tarjeta")).toBeInTheDocument();
    });

    it("shows each provider cost with its effective date range", async () => {
        const costHistory = [
            { id: 1, amount: 33952, currency: "COP", effectiveFrom: "2026-12-05", effectiveTo: "2027-01-07", eventType: "initial" },
            { id: 2, amount: 36000, currency: "COP", effectiveFrom: "2027-01-08", effectiveTo: null, eventType: "price_change" },
        ];
        apiFetch.mockImplementation(async (path) => ({
            ok: true,
            data: path === "/admin/providers" ? [{ id: 1, name: "Proveedor A", isActive: 1 }]
                : path === "/admin/provider-platforms" ? [{ id: 18, name: "Netflix Internacional" }]
                    : path === "/admin/provider-accounts/12/cost-history" ? costHistory : accounts,
        }));

        await loadedPage();
        fireEvent.click(screen.getByRole("button", { name: "Historial de costos cuenta 12" }));

        const dialog = await screen.findByRole("dialog", { name: "Historial de costos · #12" });
        expect(within(dialog).getByText("33.952 COP")).toBeInTheDocument();
        expect(within(dialog).getByText("05/12/2026 – 07/01/2027")).toBeInTheDocument();
        expect(within(dialog).getByText("36.000 COP")).toBeInTheDocument();
        expect(within(dialog).getByText("08/01/2027 – Pendiente de renovación")).toBeInTheDocument();
        expect(within(dialog).getByText("Costo programado")).toBeInTheDocument();
    });

    it("ranks only providers with active Netflix accounts", async () => {
        apiFetch.mockImplementation(async (path) => ({
            ok: true,
            data: path === "/admin/providers" ? [
                { id: 1, name: "Mayor histórico", isActive: 1, accountCount: 90, activeAccountCount: 0 },
                { id: 2, name: "Más activas", isActive: 1, accountCount: 8, activeAccountCount: 8 },
                { id: 3, name: "Menos activas", isActive: 1, accountCount: 70, activeAccountCount: 3 },
            ] : path === "/admin/provider-platforms" ? [{ id: 18, name: "Netflix Internacional" }] : accounts,
        }));
        render(<AdminProviders />);

        await screen.findByRole("button", { name: "Editar cuenta 12" });
        const ranking = screen.getByText("Top 5 proveedores").closest("details");
        expect(within(ranking).getByText("Más activas")).toBeInTheDocument();
        expect(within(ranking).getByText("Menos activas")).toBeInTheDocument();
        expect(within(ranking).queryByText("Mayor histórico")).not.toBeInTheDocument();
        expect(within(ranking).getByText("8 activas")).toBeInTheDocument();
        expect(within(ranking).queryByText(/total/)).not.toBeInTheDocument();
    });

    it("filters expired card renewals and reported accounts", async () => {
        const section = await loadedPage();
        fireEvent.change(screen.getByLabelText("Filtrar vencimientos de renovación de tarjeta"), { target: { value: "expired" } });
        fireEvent.change(screen.getByLabelText("Filtrar reportes al proveedor"), { target: { value: "reported" } });
        expect(within(section).getAllByRole("row")).toHaveLength(2);
        expect(within(section).getByText("account12@example.com")).toBeInTheDocument();
    });

    it("highlights overdue card renewals only for active accounts", async () => {
        const overdueAccount = { ...accounts[1], id: 13, accountEmail: "card-overdue@example.com", cardRenewalDate: dateWithOffset(-1), providerReportedAt: null };
        const futureAccount = { ...accounts[2], id: 14, accountEmail: "card-future@example.com", cardRenewalDate: dateWithOffset(1), providerReportedAt: null };
        const inactiveAccount = { ...accounts[0], id: 15, accountEmail: "card-inactive@example.com", cardRenewalDate: dateWithOffset(-1) };
        apiFetch.mockImplementation(async (path) => ({
            ok: true,
            data: path === "/admin/providers" ? [{ id: 1, name: "Proveedor A", isActive: 1 }]
                : path === "/admin/provider-platforms" ? [{ id: 18, name: "Netflix Internacional" }]
                    : [...accounts, overdueAccount, futureAccount, inactiveAccount],
        }));
        const section = await loadedPage();

        const overdueRow = within(section).getByText("card-overdue@example.com").closest("tr");
        const renewalCell = overdueRow.querySelector('[data-card-renewal-status="overdue"]');
        expect(renewalCell).toHaveStyle({ color: "#fca5a5", backgroundColor: "rgba(239, 68, 68, 0.12)" });
        expect(within(renewalCell).getByText("Vencida · revisar")).toBeInTheDocument();
        expect(within(section).getByText("card-future@example.com").closest("tr").querySelector('[data-card-renewal-status="overdue"]')).toBeNull();
        expect(within(section).getByText("card-inactive@example.com").closest("tr").querySelector('[data-card-renewal-status="overdue"]')).toBeNull();
    });

    it("estimates renewal cash for a selected day and provider", async () => {
        const expiringAccounts = [
            { ...accounts[1], id: 13, expiresAt: dateWithOffset(0), amount: 33000 },
            { ...accounts[2], id: 14, expiresAt: dateWithOffset(0), amount: 33000 },
            { ...accounts[3], id: 15, providerId: 2, providerName: "Proveedor B", expiresAt: dateWithOffset(0), amount: 50000 },
            { ...accounts[4], id: 16, providerName: "Streaming Box", expiresAt: dateWithOffset(0), amount: 100000, providerReportedAt: "2026-10-12 10:00" },
            { ...accounts[5], id: 17, status: "inactive", expiresAt: dateWithOffset(0), amount: 70000 },
            { ...accounts[6], id: 18, expiresAt: dateWithOffset(1), amount: 90000 },
        ];
        apiFetch.mockImplementation(async (path) => ({
            ok: true,
            data: path === "/admin/providers"
                ? [{ id: 1, name: "Proveedor A", isActive: 1 }, { id: 2, name: "Proveedor B", isActive: 1 }, { id: 4, name: "Streaming Box", isActive: 1 }]
                : path === "/admin/provider-platforms" ? [{ id: 18, name: "Netflix Internacional" }]
                    : [...accounts, ...expiringAccounts],
        }));
        render(<AdminProviders />);

        await screen.findByRole("button", { name: "Editar cuenta 12" });
        const panel = document.querySelector(".admin-providers-cash-renewal-panel");
        fireEvent.click(panel.querySelector("summary"));
        expect(within(panel).getByLabelText("Fecha de vencimiento para preparar caja")).toHaveValue(dateWithOffset(0));
        expect(within(panel).getByText(/Netflix Internacional · 3 cuenta\(s\)/)).toBeInTheDocument();
        expect(within(panel).getAllByText("116.000 COP")).toHaveLength(2);
        expect(within(panel).queryByText("100.000 COP")).not.toBeInTheDocument();

        fireEvent.change(within(panel).getByLabelText("Filtrar caja por proveedor"), { target: { value: "2" } });
        expect(within(panel).getByText(`1 cuenta(s) activas · ${dateWithOffset(0).split("-").reverse().join("/")}`)).toBeInTheDocument();
        expect(within(panel).getAllByText("50.000 COP")).toHaveLength(2);
        expect(within(panel).queryByText("66.000 COP")).not.toBeInTheDocument();
    });

    it("keeps every overdue Netflix card renewal pending until its date is updated or account disabled", async () => {
        const inWindowAccounts = accounts.map((account) => account.id === 12 ? { ...account, cardRenewalDate: dateWithOffset(0) } : account);
        const hboAccount = { ...accounts[1], id: 13, platformName: "HBO Max", accountEmail: "hbo@example.com" };
        const promoAccount = { ...accounts[2], id: 14, providerId: 2, providerName: "Proveedor B", platformName: "Promo", accountEmail: "netflix-promo@example.com", cardRenewalDate: dateWithOffset(-7) };
        const overdueAccount = { ...accounts[3], id: 15, accountEmail: "netflix-overdue@example.com", cardRenewalDate: dateWithOffset(-8) };
        const futureAccount = { ...accounts[4], id: 16, accountEmail: "netflix-future@example.com", cardRenewalDate: dateWithOffset(1) };
        const inactiveAccount = { ...accounts[5], id: 17, accountEmail: "netflix-inactive@example.com", status: "inactive", cardRenewalDate: dateWithOffset(-12) };
        apiFetch.mockImplementation(async (path) => ({
            ok: true,
            data: path === "/admin/providers" ? [{ id: 1, name: "Proveedor A", isActive: 1 }, { id: 2, name: "Proveedor B", isActive: 1 }]
                : path === "/admin/provider-platforms" ? [{ id: 18, name: "Netflix Internacional" }]
                    : [...inWindowAccounts, hboAccount, promoAccount, overdueAccount, futureAccount, inactiveAccount],
        }));
        render(<AdminProviders />);

        await screen.findByRole("button", { name: "Editar cuenta 12" });
        const panel = document.querySelector(".admin-providers-card-renewal-panel");
        fireEvent.click(panel.querySelector("summary"));
        expect(within(panel).getByText("account12@example.com")).toBeInTheDocument();
        expect(within(panel).getByText("netflix-promo@example.com")).toBeInTheDocument();
        expect(within(panel).getByText("netflix-overdue@example.com")).toBeInTheDocument();
        expect(within(panel).queryByText("hbo@example.com")).not.toBeInTheDocument();
        expect(within(panel).queryByText("netflix-future@example.com")).not.toBeInTheDocument();
        expect(within(panel).queryByText("netflix-inactive@example.com")).not.toBeInTheDocument();

        fireEvent.change(within(panel).getByLabelText("Filtrar renovación de tarjeta por proveedor"), { target: { value: "2" } });
        expect(within(panel).getByText("netflix-promo@example.com")).toBeInTheDocument();
        expect(within(panel).queryByText("account12@example.com")).not.toBeInTheDocument();
        expect(within(panel).queryByText("netflix-overdue@example.com")).not.toBeInTheDocument();
    });

    it("excludes reported Streaming Box Netflix accounts from both renewal modules", async () => {
        const upcomingDate = new Date();
        upcomingDate.setDate(upcomingDate.getDate() + 3);
        const date = `${upcomingDate.getFullYear()}-${String(upcomingDate.getMonth() + 1).padStart(2, "0")}-${String(upcomingDate.getDate()).padStart(2, "0")}`;
        const reportedAccount = {
            ...accounts[3],
            id: 13,
            providerId: 4,
            providerName: "Streaming Box",
            accountEmail: "reported-netflix@example.com",
            expiresAt: date,
            cardRenewalDate: date,
            providerReportedAt: "2026-10-12 10:00",
        };
        apiFetch.mockImplementation(async (path) => ({
            ok: true,
            data: path === "/admin/providers"
                ? [{ id: 1, name: "Proveedor A", isActive: 1 }, { id: 4, name: "Streaming Box", isActive: 1 }]
                : path === "/admin/provider-platforms" ? [{ id: 18, name: "Netflix Internacional" }]
                    : [...accounts, reportedAccount],
        }));
        render(<AdminProviders />);

        await screen.findByText("Renovación de tarjeta · Netflix");
        const upcomingPanel = screen.getByText("Recordatorio de renovación").closest("details");
        const cardPanel = document.querySelector(".admin-providers-card-renewal-panel");
        fireEvent.click(upcomingPanel.querySelector("summary"));
        fireEvent.click(cardPanel.querySelector("summary"));

        expect(within(upcomingPanel).queryByText("reported-netflix@example.com")).not.toBeInTheDocument();
        expect(within(cardPanel).queryByText("reported-netflix@example.com")).not.toBeInTheDocument();
    });

    it("starts with the modules collapsed while keeping the accounts table available", async () => {
        const section = await loadedPage();
        const modules = [...document.querySelectorAll(".admin-providers-module")];
        expect(modules).toHaveLength(7);
        expect(modules.every((module) => !module.open)).toBe(true);
        expect(section).toBeVisible();
        expect(document.querySelector(".admin-providers-management-grid").compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

        const registeredProviders = modules[0];
        fireEvent.click(registeredProviders.querySelector("summary"));
        expect(registeredProviders.open).toBe(true);
        expect(within(registeredProviders).getByRole("columnheader", { name: "WhatsApp" })).toBeVisible();

        const ranking = modules[1];
        fireEvent.click(ranking.querySelector("summary"));
        expect(ranking.open).toBe(true);
        expect(within(ranking).getByText("Aún no hay proveedores para mostrar.")).toBeVisible();

        fireEvent.click(screen.getByRole("button", { name: "Editar" }));
        await waitFor(() => expect(modules[5].open).toBe(true));
    });

    it("shows additional pages and does not count overdue days for inactive accounts", async () => {
        const section = await loadedPage();
        fireEvent.click(screen.getByRole("button", { name: "Página siguiente" }));
        const inactiveRow = within(section).getByText("account1@example.com").closest("tr");
        const activeRow = within(section).getByText("account2@example.com").closest("tr");
        expect(within(inactiveRow).queryByText(/Vencida hace/)).not.toBeInTheDocument();
        expect(within(activeRow).getByText(/Vencida hace/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Página siguiente" })).toBeDisabled();
    });

    it("exports every account, includes card dates, and omits replacement history", async () => {
        const jsonToSheet = vi.fn(() => ({}));
        loadXlsx.mockResolvedValue({ utils: { json_to_sheet: jsonToSheet, book_new: () => ({}), book_append_sheet: vi.fn() }, writeFile: vi.fn() });
        await loadedPage();
        fireEvent.click(screen.getByRole("button", { name: "Exportar todas" }));
        await waitFor(() => expect(jsonToSheet).toHaveBeenCalled());
        const rows = jsonToSheet.mock.calls[0][0];
        expect(rows).toHaveLength(12);
        expect(rows[0]["Renovación tarjeta"]).toBe("02/01/2000");
        expect(rows.at(-1)["Días restantes"]).toBe("");
        expect(Object.keys(rows[0])).not.toContain("Histórico");
    });
});
