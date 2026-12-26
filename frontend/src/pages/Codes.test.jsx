import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { apiGet, apiLogout, apiPost } from "../api/api";
import { useAuth } from "../context/AuthContext.jsx";
import Codes from "./Codes.jsx";

vi.mock("../api/api", () => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiLogout: vi.fn() }));
vi.mock("../context/AuthContext.jsx", () => ({ useAuth: vi.fn() }));
vi.mock("../components/dashboard/Sidebar.jsx", () => ({ default: () => <aside /> }));

describe("YouTube subscription lookup feedback", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
        apiGet.mockResolvedValue({
            ok: false,
            status: 404,
            data: { message: "No se encontro una suscripcion valida de YouTube para este usuario." },
        });
        apiLogout.mockResolvedValue({ ok: true });
        apiPost.mockResolvedValue({
            ok: true,
            data: {
                ok: true,
                orderNumber: 9736,
                platform: "Crunchyroll",
                type: "approval",
                message: "Ya se aprobó tu ingreso en Crunchyroll. Refresca la pestaña del dispositivo para continuar.",
            },
        });
    });

    it.each([
        { role: "admin", warningVisible: false },
        { role: "user", warningVisible: true },
    ])("$role sees the expected feedback for a missing YouTube subscription", async ({ role, warningVisible }) => {
        useAuth.mockReturnValue({ user: { id: 1, role }, setUser: vi.fn() });
        render(<MemoryRouter><Codes /></MemoryRouter>);

        fireEvent.change(screen.getByPlaceholderText("#12345"), { target: { value: "9736" } });
        fireEvent.click(screen.getByText("YouTube", { exact: true }));
        fireEvent.click(await screen.findByRole("button", { name: "Sí, solicitar" }));

        await waitFor(() => expect(apiGet).toHaveBeenCalledWith("/orders/9736/totp", { timeoutMs: 60000 }));
        if (warningVisible) {
            expect(await screen.findByText("No se encontro una suscripcion valida de YouTube para este usuario.")).toBeInTheDocument();
        } else {
            expect(screen.queryByText("No se encontro una suscripcion valida de YouTube para este usuario.")).not.toBeInTheDocument();
            expect(screen.queryByText("Aviso", { exact: true })).not.toBeInTheDocument();
        }
    });

    it("keeps unrelated 404 errors visible to admins", async () => {
        useAuth.mockReturnValue({ user: { id: 1, role: "admin" }, setUser: vi.fn() });
        apiGet.mockResolvedValue({ ok: false, status: 404, data: { message: "No se encontró el pedido." } });
        render(<MemoryRouter><Codes /></MemoryRouter>);

        fireEvent.change(screen.getByPlaceholderText("#12345"), { target: { value: "9736" } });
        fireEvent.click(screen.getByText("YouTube", { exact: true }));
        fireEvent.click(await screen.findByRole("button", { name: "Sí, solicitar" }));

        expect(await screen.findByText("No se encontró el pedido.")).toBeInTheDocument();
    });

    it("requests only Crunchyroll approval and shows the refresh instruction", async () => {
        useAuth.mockReturnValue({ user: { id: 1, role: "admin" }, setUser: vi.fn() });
        render(<MemoryRouter><Codes /></MemoryRouter>);

        fireEvent.change(screen.getByPlaceholderText("#12345"), { target: { value: "9736" } });
        fireEvent.click(screen.getByRole("button", { name: "Aprobar ingreso" }));

        await waitFor(() => expect(apiPost).toHaveBeenCalledWith(
            "/api/codes/crunchyroll/request",
            { orderNumber: "9736", action: "approve" },
            { timeoutMs: 95000 },
        ));
        expect(await screen.findByText("Ingreso aprobado")).toBeInTheDocument();
        expect(screen.getByText("Ya se aprobó tu ingreso en Crunchyroll. Refresca la pestaña del dispositivo para continuar.")).toBeInTheDocument();
    });
});
