module.exports = {
    id: "069_admin_operation_idempotency",
    name: "Make CRM administrative sales and renewals idempotent",
    async up({ query }) {
        await query(`
            CREATE TABLE IF NOT EXISTS admin_operation_idempotency (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                actor_user_id INT NOT NULL,
                idempotency_key VARCHAR(128) NOT NULL,
                operation_type VARCHAR(32) NOT NULL,
                request_hash CHAR(64) NOT NULL,
                response_cipher LONGBLOB NULL,
                response_iv VARBINARY(12) NULL,
                response_tag VARBINARY(16) NULL,
                order_id BIGINT UNSIGNED NULL,
                subscription_id BIGINT UNSIGNED NULL,
                created_at DATETIME NOT NULL,
                completed_at DATETIME NULL,
                result_expires_at DATETIME NOT NULL,
                PRIMARY KEY (id),
                UNIQUE KEY admin_operation_actor_key_uq (actor_user_id, idempotency_key),
                KEY admin_operation_expiry_idx (result_expires_at),
                KEY admin_operation_order_idx (order_id),
                KEY admin_operation_subscription_idx (subscription_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
    },
};
