const { stat } = require("node:fs/promises");
const path = require("node:path");

// An operator can quarantine one assignment without storing any credentials.
async function deliveryReview(order, account, platform, action, inspect = stat) {
    if (platform !== "netflix" || action !== "temporary") return null;
    const marker = path.resolve(__dirname, "../../storage/delivery-review",
        `netflix-temporary-${Number(order)}-${Number(account)}.hold`);
    try {
        await inspect(marker);
    } catch (error) {
        if (error.code === "ENOENT") return null;
        // Never release a response when the review state is unreadable.
        console.error("[delivery-review] Cannot check hold", error.code);
    }
    return {
        http: 409,
        body: {
            ok: false,
            status: "blocked",
            message: "Entrega temporal en revisión. Contacta a Soporte con el ID de tu venta.",
        },
    };
}

module.exports = { deliveryReview };
