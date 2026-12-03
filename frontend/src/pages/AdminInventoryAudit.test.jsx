import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ apiGet: vi.fn(), apiFetch: vi.fn(), navigate: vi.fn() }));

vi.mock("../api/api.js", () => ({ apiGet: mocks.apiGet, apiFetch: mocks.apiFetch }));
vi.mock("react-router-dom", async (importOriginal) => ({
    ...(await importOriginal()),
    useNavigate: () => mocks.navigate,
}));
vi.mock("../components/admin/AdminSidebar.jsx", () => ({ default: () => null }));
vi.mock("../context/AuthContext.jsx", () => ({ useAuth: () => ({ user: { id: 1, role: "admin" } }) }));
vi.mock("../hooks/useAppLogout.js", () => ({ default: () => vi.fn() }));
vi.mock("../utils/loadXlsx.js", () => ({ loadXlsx: vi.fn() }));

import AdminInventoryAudit from "./AdminInventoryAudit.jsx";

const audit = {
    generatedAt: "2026-12-01T12:00:00.000Z",
    rules: [{ platformId: 11, platformName: "Netflix", expectedProfiles: 2 }],
    excluded: {},
    rows: [{
        platformId: 11,
        platformName: "Netflix",
        accountEmail: "stream@example.test",
        providerId: 5,
        providerName: "Proveedor de prueba",
        providerAccountId: 20,
        accountActive: true,
        freeProfiles: [2],
        occupiedProfiles: [1],
        reviewProfiles: [],
        duplicateProfiles: [],
        availability: "with_free",
        classification: "complete",
        reviewReasons: [],
        profiles: [
            { number: 1, state: "occupied", accountIds: [101], buyerEmails: ["buyer@example.test"], activeSubscriptionId: 721, activeSubscriptionCount: 1, expiresAt: "2026-12-20" },
            { number: 2, state: "free", accountIds: [102], buyerEmails: [], activeSubscriptionCount: 0, expiresAt: null },
        ],
    }],
};

afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    localStorage.clear();
});

describe("AdminInventoryAudit profile actions", () => {
    it("shows free state without a stale date and disables an occupied profile through expiration attendance", async () => {
        mocks.apiGet.mockImplementation(async (path) => path === "/admin/platforms"
            ? { ok: true, data: [{ id: 11, name: "Netflix", is_active: 1 }] }
            : { ok: true, data: audit });
        mocks.apiFetch.mockResolvedValue({ ok: true, data: { ok: true, profileDisabled: true } });
        vi.spyOn(window, "confirm").mockReturnValue(true);

        render(<AdminInventoryAudit />);
        await screen.findByText("stream@example.test");
        fireEvent.click(screen.getByRole("button", { name: "Detalle de stream@example.test" }));

        expect(await screen.findByText("Perfil libre.")).toBeInTheDocument();
        expect(screen.getByText(/Vence:/)).toHaveTextContent("2026");
        expect(screen.queryByText(/Fecha del perfil:/)).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Deshabilitar perfil" }));
        await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith(
            "/admin/orders/721/attend",
            expect.objectContaining({ method: "POST", body: JSON.stringify({ is_attended: true }) }),
        ));
        expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("Se conservarán el ID de venta"));
    });

    it("reactivates an eligible disabled sale and exposes its replacement link", async () => {
        const restoreAudit = {
            ...audit,
            rules: [{ platformId: 11, platformName: "Netflix", expectedProfiles: 3 }],
            rows: [{
                ...audit.rows[0],
                profiles: [...audit.rows[0].profiles, {
                    number: 3,
                    state: "unavailable",
                    accountIds: [103],
                    buyerEmails: [],
                    activeSubscriptionId: null,
                    activeSubscriptionCount: 0,
                    restorableSubscriptionId: 723,
                    expiresAt: null,
                    lastDisabledAt: "2026-12-02",
                }],
            }],
        };
        mocks.apiGet.mockImplementation(async (path) => path === "/admin/platforms"
            ? { ok: true, data: [{ id: 11, name: "Netflix", is_active: 1 }] }
            : { ok: true, data: restoreAudit });
        mocks.apiFetch.mockResolvedValue({ ok: true, data: { ok: true, profileReactivated: true, credentialUrl: "https://strbx.example.test/s/new-token" } });
        vi.spyOn(window, "confirm").mockReturnValue(true);

        render(<AdminInventoryAudit />);
        await screen.findByText("stream@example.test");
        fireEvent.click(screen.getByRole("button", { name: "Detalle de stream@example.test" }));
        fireEvent.click(await screen.findByRole("button", { name: "Reactivar y restaurar link" }));

        await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith(
            "/admin/orders/723/reactivate",
            expect.objectContaining({ method: "POST" }),
        ));
        expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("se generará un enlace nuevo"));
        expect(await screen.findByRole("link", { name: "Abrir enlace nuevo" })).toHaveAttribute("href", "https://strbx.example.test/s/new-token");
    });
});
