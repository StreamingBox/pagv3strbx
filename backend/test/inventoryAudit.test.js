const assert = require("node:assert/strict");
const test = require("node:test");
const pool = require("../src/db");
const { buildAuditRows, getInventoryAudit, normalizeAuditRules } = require("../src/services/inventoryAudit.service");

const rules = [{ platformId: 11, expectedProfiles: 5 }];

test("normalizes profile references and removes repeated platforms", () => {
    assert.deepEqual(normalizeAuditRules([
        { platformId: 11, expectedProfiles: 5 },
        { platform_id: 11, expected_profiles: 7 },
    ]), [{ platformId: 11, expectedProfiles: 7 }]);
});

test("uses the same subscription contract date as inventory and expirations", async () => {
    const queries = [];
    const originalQuery = pool.query;
    pool.query = async (sql) => {
        queries.push(sql);
        if (sql.includes("SELECT id, name, slug, is_active")) {
            return [[{ id: 11, name: "Netflix", slug: "netflix", is_active: 1 }], []];
        }
        return [[], []];
    };

    try {
        await getInventoryAudit(rules);
    } finally {
        pool.query = originalQuery;
    }

    const accountQuery = queries.find((sql) => sql.includes("FROM platform_accounts pa"));
    assert.match(accountQuery, /SELECT DATE_FORMAT\(DATE\(active_sub\.expires_at\), '%Y-%m-%d'\)/);
    assert.doesNotMatch(accountQuery, /DATE\(CONVERT_TZ\(active_sub\.expires_at/);
});

test("does not exclude provider accounts for a one-day expiry, but excludes older ones", async () => {
    const queries = [];
    const originalQuery = pool.query;
    pool.query = async (sql) => {
        queries.push(sql);
        if (sql.includes("SELECT id, name, slug, is_active")) {
            return [[{ id: 11, name: "Netflix", slug: "netflix", is_active: 1 }], []];
        }
        return [[], []];
    };

    try {
        await getInventoryAudit(rules);
    } finally {
        pool.query = originalQuery;
    }

    const providerQuery = queries.find((sql) => sql.includes("FROM provider_accounts pa"));
    assert.match(providerQuery, /pa\.expires_at < DATE_SUB\(DATE\(CONVERT_TZ\(UTC_TIMESTAMP\(\), '\+00:00', '-05:00'\)\), INTERVAL 1 DAY\)\) AS provider_expired/);

    const yesterday = buildAuditRows([], rules, [{ ...provider, expires_at: "2026-12-08", provider_expired: 0 }])[0];
    const older = buildAuditRows([], rules, [{ ...provider, expires_at: "2026-12-07", provider_expired: 1 }])[0];
    assert.equal(yesterday.accountActive, true);
    assert.equal(yesterday.excludedReason, null);
    assert.equal(older.accountActive, false);
    assert.equal(older.excludedReason, "provider_expired");
});

test("allows reactivation when a disabled inventory record still has its previous assigned status", async () => {
    const queries = [];
    const originalQuery = pool.query;
    pool.query = async (sql) => {
        queries.push(sql);
        if (sql.includes("SELECT id, name, slug, is_active")) return [[{ id: 11, name: "Netflix", slug: "netflix", is_active: 1 }], []];
        return [[], []];
    };

    try {
        await getInventoryAudit([{ platformId: 11, expectedProfiles: 5 }]);
    } finally {
        pool.query = originalQuery;
    }

    const accountQuery = queries.find((sql) => sql.includes("FROM platform_accounts pa"));
    const restorableQuery = accountQuery.slice(accountQuery.indexOf("(SELECT disabled_sub.id"), accountQuery.indexOf("AS restorable_subscription_id"));
    assert.match(restorableQuery, /pa\.status = 'expired' OR pa\.status = disabled\.previous_status/);
    assert.doesNotMatch(restorableQuery, /AND pa\.status = 'expired'/);
});

test("returns excluded accounts separately without client or action data", async () => {
    const originalQuery = pool.query;
    pool.query = async (sql) => {
        if (sql.includes("SELECT id, name, slug, is_active")) return [[{ id: 11, name: "Netflix", slug: "netflix", is_active: 1 }], []];
        if (sql.includes("FROM platform_accounts pa")) return [[{
            account_id: 1,
            platform_id: 11,
            platform_name: "Netflix",
            account_email: "account@example.test",
            profile_number: 1,
            status: "assigned",
            assigned_to_user_id: 8,
            buyer_email: "customer@example.test",
            has_active_subscription: 1,
            active_subscription_id: 722,
            active_subscription_count: 1,
            active_subscription_expires_at: "2026-12-20",
            master_status: "inactive",
        }], []];
        if (sql.includes("FROM provider_accounts pa")) return [[{
            id: 90,
            provider_id: 4,
            provider_name: "Proveedor de prueba",
            provider_active: 1,
            platform_id: 11,
            platform_name: "Netflix",
            account_email: "account@example.test",
            status: "active",
            provider_expired: 0,
            master_status: "inactive",
        }], []];
        return [[], []];
    };

    try {
        const audit = await getInventoryAudit([{ platformId: 11, expectedProfiles: 5 }]);
        assert.equal(audit.rows.length, 0);
        assert.equal(audit.excludedRows.length, 1);
        assert.equal(audit.excludedRows[0].excludedReason, "master_down");
        assert.equal(audit.excludedRows[0].profiles[0].state, "occupied");
        assert.deepEqual(audit.excludedRows[0].profiles[0].buyerEmails, []);
        assert.equal(audit.excludedRows[0].profiles[0].activeSubscriptionId, null);
    } finally {
        pool.query = originalQuery;
    }
});

test("marks a complete account when every expected profile is available or has a current subscription", () => {
    const rows = buildAuditRows([
        { account_id: 1, platform_id: 11, platform_name: "Netflix", account_email: "one@example.com", profile_number: 1, status: "available" },
        { account_id: 2, platform_id: 11, platform_name: "Netflix", account_email: "one@example.com", profile_number: 2, status: "assigned", has_active_subscription: 1 },
        { account_id: 3, platform_id: 11, platform_name: "Netflix", account_email: "one@example.com", profile_number: 3, status: "sold", has_active_subscription: 1 },
        { account_id: 4, platform_id: 11, platform_name: "Netflix", account_email: "one@example.com", profile_number: 4, status: "available" },
        { account_id: 5, platform_id: 11, platform_name: "Netflix", account_email: "one@example.com", profile_number: 5, status: "available" },
    ], rules);
    assert.equal(rows[0].classification, "complete");
    assert.deepEqual(rows[0].missingProfiles, []);
    assert.deepEqual(rows[0].coveredProfiles, [1, 2, 3, 4, 5]);
});

test("reports missing, duplicate and invalid profiles as an exception", () => {
    const rows = buildAuditRows([
        { account_id: 10, platform_id: 11, platform_name: "Netflix", account_email: "two@example.com", profile_number: 1, status: "available" },
        { account_id: 11, platform_id: 11, platform_name: "Netflix", account_email: "two@example.com", profile_number: 1, status: "assigned", has_active_subscription: 1 },
        { account_id: 12, platform_id: 11, platform_name: "Netflix", account_email: "two@example.com", profile_number: 6, status: "available" },
        { account_id: 13, platform_id: 11, platform_name: "Netflix", account_email: "two@example.com", profile_number: 2, status: "inactive" },
    ], rules);
    assert.equal(rows[0].classification, "exception");
    assert.deepEqual(rows[0].duplicateProfiles, [1]);
    assert.deepEqual(rows[0].invalidProfiles, [6]);
    assert.deepEqual(rows[0].missingProfiles, [3, 4, 5]);
    assert.deepEqual(rows[0].uncoveredProfiles, [2]);
});

test("does not count an assigned profile without a current subscription or legacy assignment", () => {
    const rows = buildAuditRows([
        { account_id: 30, platform_id: 11, platform_name: "Netflix", account_email: "legacy@example.com", profile_number: 1, status: "assigned" },
        { account_id: 31, platform_id: 11, platform_name: "Netflix", account_email: "legacy@example.com", profile_number: 2, status: "available" },
        { account_id: 32, platform_id: 11, platform_name: "Netflix", account_email: "legacy@example.com", profile_number: null, status: "" },
    ], rules);
    assert.equal(rows[0].classification, "exception");
    assert.deepEqual(rows[0].coveredProfiles, [2]);
    assert.deepEqual(rows[0].uncoveredProfiles, [1]);
    assert.deepEqual(rows[0].unprofiledRecords, [32]);
});

test("keeps master-down accounts visible but excludes them from exceptions", () => {
    const rows = buildAuditRows([
        { account_id: 20, platform_id: 11, platform_name: "Netflix", account_email: "down@example.com", profile_number: 1, status: "inactive", master_status: "inactive", master_note: "Cuenta caida" },
    ], rules);
    assert.equal(rows[0].classification, "excluded_down");
    assert.equal(rows[0].masterMarkedDown, true);
    assert.deepEqual(rows[0].reviewReasons, ["cuenta maestra marcada como caida"]);
});

const provider = { id: 90, platform_id: 11, platform_name: "Netflix", account_email: "stock@example.com", provider_id: 4, provider_name: "StoreTools", status: "active", provider_active: 1 };
const profile = (number, extra = {}) => ({ account_id: number, platform_id: 11, platform_name: "Netflix", account_email: "stock@example.com", profile_number: number, status: "available", ...extra });

test("separates free, occupied, missing and replaced profiles without treating a replacement as a vacancy", () => {
    const [row] = buildAuditRows([
        profile(1),
        profile(2, { status: "assigned", has_active_subscription: 1 }),
        profile(3, { status: "sold", has_replacement_out: 1, has_legacy_active_assignment: 1 }),
        profile(5, { status: "down" }),
    ], rules, [provider]);
    assert.deepEqual(row.freeProfiles, [1]);
    assert.deepEqual(row.occupiedProfiles, [2]);
    assert.deepEqual(row.profiles.map((item) => item.state), ["free", "occupied", "replaced", "missing", "unavailable"]);
    assert.equal(row.providerId, 4);
    assert.equal(row.accountActive, true);
});

test("an inactive provider account is excluded even when inventory claims it has free profiles", () => {
    const [row] = buildAuditRows([profile(1)], rules, [{ ...provider, status: "inactive" }]);
    assert.equal(row.accountActive, false);
    assert.equal(row.excludedReason, "provider_inactive");
});

test("uses the latest provider record including deactivation and excludes expired accounts and disabled providers", () => {
    const records = [profile(1)];
    assert.equal(buildAuditRows(records, rules, [provider, { ...provider, id: 91, status: "inactive" }])[0].accountActive, false);
    assert.equal(buildAuditRows(records, rules, [{ ...provider, provider_expired: 1 }])[0].excludedReason, "provider_expired");
    assert.equal(buildAuditRows(records, rules, [{ ...provider, provider_active: 0 }])[0].accountActive, false);
});

test("matches provider and profile records across Netflix variants and trimmed email casing", () => {
    const international = { ...provider, platform_id: 18, platform_name: "Netflix Internacional", account_email: " STOCK@example.com " };
    const [row] = buildAuditRows([profile(1), profile(2, { platform_id: 18, platform_name: "Netflix Internacional" })], [...rules, { platformId: 18, expectedProfiles: 5 }], [international]);
    assert.equal(row.platformId, 18);
    assert.equal(row.providerName, "StoreTools");
    assert.deepEqual(row.freeProfiles, [1, 2]);
    assert.equal(row.expectedProfiles, 5);
});

test("a provider account without loaded inventory has missing profiles rather than sellable slots", () => {
    const [row] = buildAuditRows([], rules, [provider]);
    assert.deepEqual(row.freeProfiles, []);
    assert.deepEqual(row.missingProfiles, [1, 2, 3, 4, 5]);
    assert.equal(row.availability, "review");
});

test("free inventory cannot override a live subscription on the same profile, even on another record", () => {
    const [row] = buildAuditRows([profile(1), profile(1, { account_id: 19, status: "sold", has_active_subscription: 1 })], rules, [provider]);
    assert.deepEqual(row.freeProfiles, []);
    assert.deepEqual(row.occupiedProfiles, [1]);
});

test("duplicate free records, expired stock and lingering user assignments require review", () => {
    const [row] = buildAuditRows([profile(1), profile(1, { account_id: 19 }), profile(2, { profile_expired: 1 }), profile(3, { assigned_to_user_id: 7 })], rules, [provider]);
    assert.deepEqual(row.freeProfiles, []);
    assert.deepEqual(row.profiles.slice(0, 3).map((item) => item.state), ["review", "review", "review"]);
});

test("an explicitly reloaded replacement profile can be free again", () => {
    const [row] = buildAuditRows([profile(1, { has_replacement_out: 1 })], rules, [provider]);
    assert.deepEqual(row.freeProfiles, [1]);
});

test("historical replaced records do not make a current profile a duplicate", () => {
    const [row] = buildAuditRows([profile(1), profile(1, { account_id: 19, status: "sold", has_replacement_out: 1 })], rules, [provider]);
    assert.deepEqual(row.freeProfiles, [1]);
    assert.deepEqual(row.duplicateProfiles, []);
});

test("auditing Netflix Internacional still reads profiles stored under Netflix", () => {
    const international = { ...provider, platform_id: 18, platform_name: "Netflix Internacional" };
    const [row] = buildAuditRows([profile(1)], [{ platformId: 18, expectedProfiles: 5 }], [international]);
    assert.equal(row.platformId, 18);
    assert.deepEqual(row.freeProfiles, [1]);
});

test("groups Netflix, Netflix Internacional and Promo profiles into one account", () => {
    const international = (number) => profile(number, { platform_id: 18, platform_name: "Netflix Internacional" });
    const promo = (number) => profile(number, { platform_id: 19, platform_name: "Promo" });
    const promoProvider = { ...provider, platform_id: 19, platform_name: "Promo" };
    const [row] = buildAuditRows([
        profile(1),
        international(2),
        promo(3),
        international(4),
        promo(5),
    ], [{ platformId: 19, expectedProfiles: 5 }], [promoProvider]);

    assert.deepEqual(row.freeProfiles, [1, 2, 3, 4, 5]);
    assert.deepEqual(row.coveredProfiles, [1, 2, 3, 4, 5]);
    assert.deepEqual(row.accountIds, [1, 2, 3, 4, 5]);
    assert.equal(row.expectedProfiles, 5);
});

test("counts a live profile under an inactive Netflix variant as occupied", () => {
    const international = { ...provider, platform_id: 18, platform_name: "Netflix Internacional" };
    const oldInventory = profile(4, { account_id: 8017, platform_id: 18, platform_name: "Netflix Internacional", status: "assigned", profile_expired: 1 });
    const activePromoDelivery = profile(4, { account_id: 8625, platform_id: 56, platform_name: "Netflix Promo", status: "assigned", has_active_subscription: 1 });
    const [row] = buildAuditRows([oldInventory, activePromoDelivery], [{ platformId: 18, expectedProfiles: 5 }], [international]);

    assert.equal(row.profiles[3].state, "occupied");
    assert.deepEqual(row.profiles[3].accountIds, [8625]);
    assert.deepEqual(row.occupiedProfiles, [4]);
});

test("an active delivery without a profile number prevents advertising ambiguous free slots", () => {
    const [row] = buildAuditRows([profile(1), profile(null, { account_id: 19, status: "assigned", has_active_subscription: 1 })], rules, [provider]);
    assert.deepEqual(row.freeProfiles, []);
    assert.equal(row.profiles[0].state, "review");
    assert.ok(row.reviewReasons.includes("asignacion vigente sin perfil identificado"));
});

test("uses current expiration and suspension dates and hides stale dates from free profiles", () => {
    const [row] = buildAuditRows([
        profile(1, {
            status: "assigned",
            has_active_subscription: 1,
            active_subscription_id: 721,
            active_subscription_count: 1,
            active_subscription_expires_at: "2026-12-20",
            profile_updated_at: "2026-11-15",
        }),
        profile(2, { status: "expired", profile_expires_at: "2026-03-01", profile_updated_at: "2026-11-30" }),
        profile(3, { status: "available", profile_expires_at: "2026-04-01", profile_updated_at: "2026-10-01" }),
    ], rules);

    assert.deepEqual(row.profiles[0], {
        number: 1,
        state: "occupied",
        accountIds: [1],
        buyerEmails: [],
        activeSubscriptionId: 721,
        activeSubscriptionCount: 1,
        restorableSubscriptionId: null,
        expiresAt: "2026-12-20",
        lastDisabledAt: null,
    });
    assert.equal(row.profiles[1].state, "unavailable");
    assert.equal(row.profiles[1].expiresAt, null);
    assert.equal(row.profiles[1].lastDisabledAt, "2026-11-30");
    assert.equal(row.profiles[2].state, "free");
    assert.equal(row.profiles[2].expiresAt, null);
    assert.equal(row.profiles[2].lastDisabledAt, null);
});

test("exposes a single still-valid disabled sale for safe reactivation", () => {
    const [row] = buildAuditRows([
        profile(1),
        profile(2),
        profile(3),
        profile(4),
        profile(5, { status: "expired", restorable_subscription_id: 730 }),
    ], rules);

    assert.equal(row.profiles[4].state, "unavailable");
    assert.equal(row.profiles[4].restorableSubscriptionId, 730);
});

test("exposes reactivation when the account still has its pre-disable status alongside older replaced rows", () => {
    const [row] = buildAuditRows([
        profile(1),
        profile(2),
        profile(3),
        profile(4),
        profile(5, { status: "assigned", restorable_subscription_id: 730 }),
        profile(5, { account_id: 55, status: "expired", has_replacement_out: 1 }),
    ], rules);

    assert.equal(row.profiles[4].state, "unavailable");
    assert.equal(row.profiles[4].restorableSubscriptionId, 730);
});

test("does not expose reactivation for replaced, free, or currently occupied profiles", () => {
    const [row] = buildAuditRows([
        profile(1, { status: "expired", has_replacement_out: 1 }),
        profile(2, { status: "assigned", has_active_subscription: 1, active_subscription_id: 732, active_subscription_count: 1, restorable_subscription_id: 733 }),
        profile(3, { status: "available", restorable_subscription_id: 734 }),
    ], rules);

    assert.equal(row.profiles[0].restorableSubscriptionId, null);
    assert.equal(row.profiles[1].restorableSubscriptionId, null);
    assert.equal(row.profiles[2].restorableSubscriptionId, null);
});

test("Amazon Prime Video uses five profiles by default and allows a registered sixth only on that account", () => {
    const primeProfile = (accountEmail, accountId, number, extra = {}) => ({
        account_id: accountId,
        platform_id: 28,
        platform_name: "Amazon Prime Video",
        account_email: accountEmail,
        profile_number: number,
        status: "available",
        ...extra,
    });
    const [standard, occasionalSixth] = buildAuditRows([
        ...Array.from({ length: 5 }, (_, index) => primeProfile("five@example.com", index + 1, index + 1)),
        ...Array.from({ length: 5 }, (_, index) => primeProfile("six@example.com", index + 11, index + 1)),
        primeProfile("six@example.com", 16, 6, { status: "assigned", has_active_subscription: 1 }),
    ], [{ platformId: 28, expectedProfiles: 6 }]);

    assert.equal(standard.expectedProfiles, 5);
    assert.deepEqual(standard.invalidProfiles, []);
    assert.equal(standard.profiles.length, 5);
    assert.equal(occasionalSixth.expectedProfiles, 6);
    assert.equal(occasionalSixth.profiles[5].state, "occupied");
    assert.deepEqual(occasionalSixth.invalidProfiles, []);
});
