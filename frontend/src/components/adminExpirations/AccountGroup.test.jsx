import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import AccountGroup from "./AccountGroup.jsx";

function renderAccountGroup(isAttended, navigate = vi.fn(), overrides = {}) {
    const toggleAttended = vi.fn();
    const item = {
        id: 7288,
        platform_name: "Disney Premium",
        user_email: "customer@example.test",
        profile_number: 7,
        platform_account_id: 88,
        profile_released: 0,
        expires_date: "2026-10-30",
        is_attended: isAttended,
        ...overrides,
    };

    render(
        <table>
            <tbody>
                <AccountGroup
                    group={{ account_email: "account@example.test", rows: [item] }}
                    getDaysLeft={() => 5}
                    renderDaysBadge={(days) => <span>{days} días</span>}
                    toggleAttended={toggleAttended}
                    navigate={navigate}
                    allCollapsed={false}
                    attendedFilter="all"
                    savingIds={[]}
                />
            </tbody>
        </table>,
    );

    return { navigate, toggleAttended };
}

describe("AccountGroup renewal action", () => {
    it("disables the renewal link after the expiration is attended", () => {
        const { navigate } = renderAccountGroup(1);
        const renewButton = screen.getByRole("button", { name: "Renovar →" });

        expect(renewButton).toBeDisabled();
        expect(renewButton).toHaveAttribute("title", "Cuenta atendida. Desmárcala para habilitar la renovación.");
        fireEvent.click(renewButton);
        expect(navigate).not.toHaveBeenCalled();
    });

    it("keeps renewal available for a pending expiration with remaining days", () => {
        const { navigate } = renderAccountGroup(0);
        const renewButton = screen.getByRole("button", { name: "Renovar →" });

        expect(renewButton).toBeEnabled();
        fireEvent.click(renewButton);
        expect(navigate).toHaveBeenCalledWith("/admin/renewals", { state: { orderId: 7288 } });
    });

    it("releases the linked profile when an already-attended legacy row is processed", () => {
        const { toggleAttended } = renderAccountGroup(1);
        fireEvent.click(screen.getByRole("button", { name: "Liberar perfil" }));

        expect(toggleAttended).toHaveBeenCalledWith(7288, 1, true);
    });

    it("keeps a released profile final and visibly detached", () => {
        renderAccountGroup(1, vi.fn(), { platform_account_id: null, profile_released: 1 });

        expect(screen.getAllByText("Perfil liberado")).toHaveLength(2);
        expect(screen.getByRole("button", { name: "Perfil liberado" })).toBeDisabled();
    });
});
