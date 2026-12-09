import ProfitBox from "./ProfitBox.jsx";
import { PulsingBorder } from "@paper-design/shaders-react";
import { CreditCard } from "lucide-react";
import { displayCurrency } from "../../../utils/currency.js";
import { isLiteSite } from "../../../config/siteVariant.js";

export default function CartFooter({
    cartTotal,
    cartCurrency,
    buyLoading,
    onClear,
    onCheckout,
    checkoutDisabled,
    wallet,
    profitOpen,
    setProfitOpen,
    recordProfit,
    setRecordProfit,
    profitAmount,
    setProfitAmount,
}) {
    const liteSite = isLiteSite();

    return (
        <section className="cart-footer">
            <div className="cart-totalBlock">
                <div className="cart-totalLabel">Total</div>
                <div className="cart-totalValue">
                    {Number(cartTotal).toLocaleString("es-CO")} {displayCurrency(cartCurrency)}
                </div>
            </div>

            <div className="cart-actions">
                <button className="btn-ghost" onClick={onClear} disabled={buyLoading}>
                    Vaciar
                </button>

                {!liteSite ? (
                    <ProfitBox
                        wallet={wallet}
                        profitOpen={profitOpen}
                        setProfitOpen={setProfitOpen}
                        recordProfit={recordProfit}
                        setRecordProfit={setRecordProfit}
                        profitAmount={profitAmount}
                        setProfitAmount={setProfitAmount}
                    />
                ) : null}

                <button
                    className="btn cart-checkout-btn"
                    onClick={onCheckout}
                    disabled={buyLoading || checkoutDisabled}
                    title={checkoutDisabled ? "Confirma que leíste las características del producto" : "Finalizar compra"}
                >
                    {!buyLoading && !checkoutDisabled ? (
                        <span className="cart-checkout-shader" aria-hidden="true">
                            <PulsingBorder
                                colorBack="#00000000"
                                colors={["#22d3ee", "#60a5fa", "#34d399"]}
                                speed={0}
                                roundness={0.3}
                                thickness={0.06}
                                softness={0.1}
                                intensity={0}
                                bloom={0.18}
                                spots={1}
                                pulse={0}
                                smoke={0}
                                style={{ width: "100%", height: "100%" }}
                            />
                        </span>
                    ) : null}
                    <span className="cart-checkout-label">
                        {!buyLoading ? <CreditCard size={16} aria-hidden="true" /> : null}
                        {buyLoading ? "Procesando..." : "Finalizar compra"}
                    </span>
                </button>
            </div>
        </section>
    );
}
