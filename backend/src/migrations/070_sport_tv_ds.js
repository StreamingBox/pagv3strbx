const DETAILS = [
    "Duración: 30 días",
    "Entrega automática de usuario y contraseña.",
    "Acceso: https://sportvds.shop/",
    "Regla de uso: 1 pantalla = 1 dispositivo.",
].join("\n");

module.exports = {
    id: "070_sport_tv_ds",
    name: "Add Sport TV DS provisioning and catalog product",
    async up({ query }) {
        await query(`CREATE TABLE IF NOT EXISTS sport_tv_ds_provisions (
            provision_key VARCHAR(100) NOT NULL PRIMARY KEY,
            status ENUM('pending','ready','review','consumed') NOT NULL,
            result_cipher BLOB NULL, result_iv VARBINARY(12) NULL, result_tag VARBINARY(16) NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
        const [categories] = await query("SELECT id FROM categories WHERE slug = 'deportes' AND is_active = 1 LIMIT 1");
        if (!categories.length) throw new Error("No existe la categoría activa de deportes para Sport TV DS.");
        const [durations] = await query("SELECT id FROM durations WHERE days = 30 AND is_active = 1 ORDER BY id LIMIT 1");
        if (!durations.length) throw new Error("No existe una duración activa de 30 días.");
        const [existing] = await query("SELECT id FROM platforms WHERE slug = 'sport-tv-ds' LIMIT 1");
        let platformId = existing[0]?.id;
        if (!platformId) {
            const [insert] = await query(`INSERT INTO platforms
                (name, slug, category_id, type, is_active, allowed_currencies, is_promo,
                 show_promo_last_units, is_new_product, show_device_rule, product_details, is_event_link)
                VALUES ('Sport TV DS', 'sport-tv-ds', ?, 'correo', 1, 'COP', 0, 0, 1, 1, ?, 0)`,
            [categories[0].id, DETAILS]);
            platformId = insert.insertId;
        }
        const [prices] = await query(`SELECT id FROM platform_prices
            WHERE platform_id = ? AND duration_id = ? AND currency = 'COP' LIMIT 1`, [platformId, durations[0].id]);
        if (!prices.length) {
            await query(`INSERT INTO platform_prices
                (platform_id, duration_id, price, currency, is_active, is_renewable)
                VALUES (?, ?, 6000, 'COP', 1, 0)`, [platformId, durations[0].id]);
        }
    },
};
