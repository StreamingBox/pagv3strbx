module.exports = {
    id: "069_provider_account_cost_history",
    name: "Track provider account costs by validity period",
    async up({ query }) {
        await query(`
            CREATE TABLE IF NOT EXISTS provider_account_cost_history (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                provider_account_id INT NOT NULL,
                amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                currency VARCHAR(3) NOT NULL DEFAULT 'COP',
                effective_from DATE NOT NULL,
                effective_to DATE NULL,
                event_type VARCHAR(24) NOT NULL DEFAULT 'initial',
                changed_by_user_id INT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                UNIQUE KEY uq_provider_account_cost_start (provider_account_id, effective_from),
                INDEX idx_provider_account_cost_period (provider_account_id, effective_from, effective_to)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);

        await query(`
            INSERT IGNORE INTO provider_account_cost_history (
                provider_account_id, amount, currency, effective_from, effective_to, event_type
            )
            SELECT id, amount, currency, purchase_date, expires_at, 'initial'
            FROM provider_accounts
            WHERE purchase_date <= expires_at
        `);
    },
};
