const IGNORE_DUP_COLUMN = ["ER_DUP_FIELDNAME"];
const IGNORE_DUP_KEY = ["ER_DUP_KEYNAME"];

module.exports = {
    id: "068_subscription_renewal_reversals",
    name: "Track audited reversals of subscription renewals",
    async up({ query }) {
        await query("ALTER TABLE subscription_renewal_logs ADD COLUMN previous_subscription_expires_at DATE NULL", [], { ignoreCodes: IGNORE_DUP_COLUMN });
        await query("ALTER TABLE subscription_renewal_logs ADD COLUMN state_before_json JSON NULL", [], { ignoreCodes: IGNORE_DUP_COLUMN });
        await query("ALTER TABLE subscription_renewal_logs ADD COLUMN state_after_json JSON NULL", [], { ignoreCodes: IGNORE_DUP_COLUMN });
        await query("ALTER TABLE subscription_renewal_logs ADD COLUMN reversed_at DATETIME NULL", [], { ignoreCodes: IGNORE_DUP_COLUMN });
        await query("ALTER TABLE subscription_renewal_logs ADD COLUMN reversed_by_user_id INT NULL", [], { ignoreCodes: IGNORE_DUP_COLUMN });
        await query("ALTER TABLE subscription_renewal_logs ADD COLUMN reversal_wallet_transaction_id BIGINT NULL", [], { ignoreCodes: IGNORE_DUP_COLUMN });
        await query("ALTER TABLE subscription_renewal_logs ADD COLUMN reversal_sales_adjustment_id BIGINT UNSIGNED NULL", [], { ignoreCodes: IGNORE_DUP_COLUMN });
        await query("CREATE INDEX idx_renewal_logs_reversed_at ON subscription_renewal_logs(reversed_at)", [], { ignoreCodes: IGNORE_DUP_KEY });
    },
};
