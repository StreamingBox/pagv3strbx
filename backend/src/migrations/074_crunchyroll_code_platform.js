const CRUNCHYROLL_CODE_PLATFORM = {
    slug: "crunchyroll",
    name: "Crunchyroll",
    gmailFrom: "crunchyroll.com",
    codeRegex: "(?!)",
    maxAgeMinutes: 120,
};

module.exports = {
    id: "074_crunchyroll_code_platform",
    name: "Configure Crunchyroll sign-in approval",
    async up({ query }) {
        const [rows] = await query(
            "SELECT id FROM code_platforms WHERE LOWER(slug) = ? LIMIT 1",
            [CRUNCHYROLL_CODE_PLATFORM.slug]
        );
        if (rows.length) {
            await query(
                `UPDATE code_platforms
                    SET name = ?, gmail_from = ?, code_regex = ?, max_age_minutes = ?, is_active = 1
                  WHERE id = ?`,
                [CRUNCHYROLL_CODE_PLATFORM.name, CRUNCHYROLL_CODE_PLATFORM.gmailFrom,
                    CRUNCHYROLL_CODE_PLATFORM.codeRegex, CRUNCHYROLL_CODE_PLATFORM.maxAgeMinutes, rows[0].id]
            );
            return;
        }
        await query(
            `INSERT INTO code_platforms (slug, name, gmail_from, code_regex, max_age_minutes, is_active)
             VALUES (?, ?, ?, ?, ?, 1)`,
            [CRUNCHYROLL_CODE_PLATFORM.slug, CRUNCHYROLL_CODE_PLATFORM.name,
                CRUNCHYROLL_CODE_PLATFORM.gmailFrom, CRUNCHYROLL_CODE_PLATFORM.codeRegex,
                CRUNCHYROLL_CODE_PLATFORM.maxAgeMinutes]
        );
    },
};
