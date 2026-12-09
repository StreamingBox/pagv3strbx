import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import CartFooter from "./CartFooter.jsx";

vi.mock("@paper-design/shaders-react", () => ({
    PulsingBorder: () => <span data-testid="checkout-shader" />,
}));

function renderCartFooter(overrides = {}) {
    return render(
        <CartFooter
            cartTotal={3000}
            cartCurrency="COP"
            buyLoading={false}
            onClear={vi.fn()}
            onCheckout={vi.fn()}
            checkoutDisabled={false}
            wallet={{ currency: "COP" }}
            profitOpen={false}
            setProfitOpen={vi.fn()}
            recordProfit={false}
            setRecordProfit={vi.fn()}
            profitAmount=""
            setProfitAmount={vi.fn()}
            {...overrides}
        />
    );
}

describe("CartFooter", () => {
    it("muestra el borde Paper solo en la acción de compra habilitada", () => {
        renderCartFooter();

        expect(screen.getByRole("button", { name: "Finalizar compra" })).toBeEnabled();
        expect(screen.getByTestId("checkout-shader")).toBeInTheDocument();
    });

    it.each([
        [{ buyLoading: true }, "Procesando..."],
        [{ checkoutDisabled: true }, "Finalizar compra"],
    ])("omite el shader cuando la compra no se puede finalizar", (overrides, label) => {
        renderCartFooter(overrides);

        expect(screen.getByRole("button", { name: label })).toBeDisabled();
        expect(screen.queryByTestId("checkout-shader")).not.toBeInTheDocument();
    });
});
