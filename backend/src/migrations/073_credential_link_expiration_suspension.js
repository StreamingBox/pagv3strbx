module.exports = {
    id: "073_credential_link_expiration_suspension",
    name: "Preserve links suspended by expiration attendance",
    async up({ query }) {
        await query(
            "ALTER TABLE credential_links ADD COLUMN expiration_suspended TINYINT(1) NOT NULL DEFAULT 0",
            [],
            { ignoreCodes: ["ER_DUP_FIELDNAME"] }
        );
    },
};
