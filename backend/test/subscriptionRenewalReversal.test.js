const test = require("node:test");
const assert = require("node:assert/strict");

const { reverseSubscriptionRenewal } = require("../src/services/renewalReversal.service");

function fixtures(overrides = {}) {
    const before = {
        subscription: {
            expires_at: "2026-11-15",
            status: "expired",
            is_attended: 1,
            expiration_hidden_at: "2026-11-16 02:00:00",
            platform_account_id: 10,
        },
        accounts: [
            { id: 10, status: "assigned", assigned_to_user_id: 42, assigned_at: "2026-11-01 12:00:00", expires_at: "2026-11-16 04:59:59" },
            { id: 20, status: "available", assigned_to_user_id: null, assigned_at: null, expires_at: null },
        ],
    };
    const after = {
        subscription: {
            expires_at: "2026-12-15",
            status: "active",
            is_attended: 0,
            expiration_hidden_at: null,
            platform_account_id: 20,
        },
        accounts: [
            { id: 10, status: "available", assigned_to_user_id: null, assigned_at: null, expires_at: null },
            { id: 20, status: "assigned", assigned_to_user_id: 42, assigned_at: "2026-12-05 15:00:00", expires_at: "2026-12-16 04:59:59" },
        ],
    };
    const log = {
        id: 7,
        subscription_id: 99,
        renewal_order_id: 88,
        renewal_order_code: "RENO-TEST-7",
        user_id: 42,
        actor_user_id: 5,
        previous_account_id: 10,
        new_account_id: 20,
        previous_expires_at: "2026-11-15 04:59:59",
        new_expires_at: "2026-12-16 04:59:59",
        created_at: "2026-11-01 12:00:00",
        amount_charged: 5500,
        currency: "COP",
        deduct_wallet: 0,
        wallet_id: null,
        state_before_json: before,
        state_after_json: after,
        ...overrides.log,
    };
    const subscription = {
        id: 99,
        user_id: 42,
        platform_account_id: 20,
        expires_at: after.subscription.expires_at,
        status: after.subscription.status,
        is_attended: after.subscription.is_attended,
        expiration_hidden_at: after.subscription.expiration_hidden_at,
        ...overrides.subscription,
    };
    const accounts = overrides.accounts || after.accounts.map((account) => ({ ...account }));
    const calls = [];
    const conn = {
        async query(sql, params = []) {
            const statement = sql.replace(/\s+/g, " ").trim();
            calls.push({ statement, params });
            if (statement.startsWith("SELECT * FROM subscription_renewal_logs")) return [[{ ...log }], []];
            if (statement.startsWith("SELECT id, user_id, platform_account_id, expires_at")) return [[{ ...subscription }], []];
            if (statement.startsWith("SELECT id FROM subscription_renewal_logs")) return [overrides.laterRenewals || [], []];
            if (statement.startsWith("SELECT id, previous_account_id, new_account_id, previous_expires_at")) return [overrides.successors || [], []];
            if (statement.startsWith("SELECT id, status, assigned_to_user_id, assigned_at, expires_at FROM platform_accounts")) return [accounts, []];
            if (statement.startsWith("SELECT oi.id AS order_item_id")) return [[{
                order_item_id: 11,
                order_id: 88,
                platform_id: 3,
                price: 5500,
                cost_amount: 2000,
                cost_currency: "COP",
                order_created_at: "2026-12-05 15:00:00",
                order_currency: "COP",
            }], []];
            if (statement.startsWith("SELECT id, balance, currency FROM wallets WHERE user_id")) return [overrides.wallet ? [{ ...overrides.wallet }] : [], []];
            if (statement.startsWith("INSERT INTO wallets")) return [{ insertId: 30 }, []];
            if (statement.startsWith("INSERT INTO wallet_transactions")) return [{ insertId: 31 }, []];
            if (statement.startsWith("INSERT INTO sales_adjustments")) return [{ insertId: 32 }, []];
            return [{ affectedRows: 1 }, []];
        },
    };
    return { conn, calls, log, before, after };
}

test("returns the charged amount and restores subscription plus both account assignments", async () => {
    const { conn, calls, before } = fixtures();

    const result = await reverseSubscriptionRenewal({ conn, renewalLogId: 7, actorUserId: 5 });

    assert.equal(result.refundAmount, 5500);
    assert.equal(result.previousExpiry, before.subscription.expires_at);
    assert.equal(result.newBalance, 5500);
    assert.equal(result.walletTransactionId, 31);
    assert.equal(result.salesAdjustmentId, 32);
    assert.ok(calls.some(({ statement }) => statement.startsWith("INSERT INTO wallets")));
    assert.ok(calls.some(({ statement, params }) => statement.startsWith("INSERT INTO wallet_transactions")
        && statement.includes("'refund'") && params[3] === 7));
    assert.ok(calls.some(({ statement, params }) => statement.startsWith("UPDATE subscriptions")
        && params[0] === "2026-11-15" && params[1] === "expired" && params[2] === 1));
    assert.equal(calls.filter(({ statement }) => statement.startsWith("UPDATE platform_accounts")).length, 2);
    assert.ok(calls.some(({ statement, params }) => statement.startsWith("INSERT INTO sales_adjustments")
        && params[2] === -5500 && params[10] === 2000));
    assert.ok(calls.some(({ statement }) => statement.startsWith("UPDATE subscription_renewal_logs")
        && statement.includes("reversed_at = UTC_TIMESTAMP()")));
});

test("refuses a second reversal before issuing another refund", async () => {
    const { conn, calls } = fixtures({ log: { reversed_at: "2026-12-05 16:00:00" } });

    await assert.rejects(
        reverseSubscriptionRenewal({ conn, renewalLogId: 7, actorUserId: 5 }),
        (error) => error.status === 409 && /ya fue devuelta/i.test(error.message),
    );
    assert.equal(calls.some(({ statement }) => statement.startsWith("INSERT INTO wallet_transactions")), false);
});

test("refuses reversal if subscription state changed after renewal", async () => {
    const { conn, calls } = fixtures({ subscription: { expires_at: "2026-12-20" } });

    await assert.rejects(
        reverseSubscriptionRenewal({ conn, renewalLogId: 7, actorUserId: 5 }),
        (error) => error.status === 409 && /cambió después de renovarse/i.test(error.message),
    );
    assert.equal(calls.some(({ statement }) => statement.startsWith("INSERT INTO wallet_transactions")), false);
});

test("refuses reversal if an affected inventory account changed after renewal", async () => {
    const accounts = fixtures().after.accounts.map((account) => ({ ...account }));
    accounts[1].assigned_to_user_id = 77;
    const { conn, calls } = fixtures({ accounts });

    await assert.rejects(
        reverseSubscriptionRenewal({ conn, renewalLogId: 7, actorUserId: 5 }),
        (error) => error.status === 409 && /cuenta cambió después/i.test(error.message),
    );
    assert.equal(calls.some(({ statement }) => statement.startsWith("INSERT INTO wallet_transactions")), false);
});

test("credits an existing wallet when reversing a manually charged renewal", async () => {
    const { conn, calls } = fixtures({ wallet: { id: 12, balance: 1000, currency: "COP" } });

    const result = await reverseSubscriptionRenewal({ conn, renewalLogId: 7, actorUserId: 5 });

    assert.equal(result.newBalance, 6500);
    assert.equal(calls.some(({ statement }) => statement.startsWith("INSERT INTO wallets")), false);
    assert.ok(calls.some(({ statement, params }) => statement.startsWith("UPDATE wallets SET balance")
        && params[0] === 6500 && params[1] === 12));
});

test("requires a complete snapshot and refuses a renewal with a later active renewal", async (t) => {
    await t.test("legacy log without snapshots", async () => {
        const { conn, calls } = fixtures({ log: { state_before_json: null, state_after_json: null } });
        await assert.rejects(
            reverseSubscriptionRenewal({ conn, renewalLogId: 7, actorUserId: 5 }),
            (error) => error.status === 409 && /anterior|evidencia suficiente/i.test(error.message),
        );
        assert.equal(calls.some(({ statement }) => statement.startsWith("INSERT INTO wallet_transactions")), false);
    });

    await t.test("later active renewal", async () => {
        const { conn, calls } = fixtures({ laterRenewals: [{ id: 8 }] });
        await assert.rejects(
            reverseSubscriptionRenewal({ conn, renewalLogId: 7, actorUserId: 5 }),
            (error) => error.status === 409 && /posterior activa/i.test(error.message),
        );
        assert.equal(calls.some(({ statement }) => statement.startsWith("INSERT INTO wallet_transactions")), false);
    });
});

test("reverses a legacy same-account renewal from a verified, already-reversed successor snapshot", async () => {
    const base = fixtures();
    const { conn, calls } = fixtures({
        log: {
            previous_account_id: 20,
            new_account_id: 20,
            previous_expires_at: "2026-11-16 04:59:59",
            new_expires_at: "2026-12-16 04:59:59",
            previous_subscription_expires_at: null,
            state_before_json: null,
            state_after_json: null,
        },
        subscription: {
            platform_account_id: 20,
            expires_at: "2026-12-15",
            status: "active",
            is_attended: 0,
            expiration_hidden_at: null,
        },
        accounts: [fixtures().after.accounts[1]],
        successors: [{
            id: 8,
            previous_account_id: 20,
            new_account_id: 20,
            previous_expires_at: "2026-12-16 04:59:59",
            reversed_at: "2026-12-05 17:02:18",
            state_before_json: {
                subscription: { ...base.after.subscription, expires_at: "2026-12-15", platform_account_id: 20 },
                accounts: [{ ...base.after.accounts[1] }],
            },
        }],
    });

    const result = await reverseSubscriptionRenewal({ conn, renewalLogId: 7, actorUserId: 5 });

    assert.equal(result.snapshotSource, "verified_reversed_successor");
    assert.equal(result.previousExpiry, "2026-11-15");
    assert.ok(calls.some(({ statement, params }) => statement.startsWith("UPDATE subscriptions")
        && params[0] === "2026-11-15" && params[1] === "active" && params[2] === 0));
    assert.ok(calls.some(({ statement, params }) => statement.startsWith("UPDATE subscription_renewal_logs")
        && statement.includes("state_before_json = ?")
        && params[0].includes("verified_reversed_successor")));
});

test("does not reconstruct a legacy renewal when the current account differs from the successor snapshot", async () => {
    const { conn, calls } = fixtures({
        log: { state_before_json: null, state_after_json: null, previous_account_id: 20, new_account_id: 20 },
        accounts: [{ ...fixtures().after.accounts[1], assigned_to_user_id: 77 }],
        successors: [{
            id: 8,
            previous_account_id: 20,
            new_account_id: 20,
            previous_expires_at: "2026-12-16 04:59:59",
            reversed_at: "2026-12-05 17:02:18",
            state_before_json: {
                subscription: { ...fixtures().after.subscription, platform_account_id: 20 },
                accounts: [{ ...fixtures().after.accounts[1] }],
            },
        }],
    });

    await assert.rejects(
        reverseSubscriptionRenewal({ conn, renewalLogId: 7, actorUserId: 5 }),
        (error) => error.status === 409 && /evidencia suficiente/i.test(error.message),
    );
    assert.equal(calls.some(({ statement }) => statement.startsWith("INSERT INTO wallet_transactions")), false);
});

test("does not reconstruct a legacy renewal when its saved previous dates disagree", async () => {
    const { conn, calls } = fixtures({
        log: {
            previous_account_id: 20,
            new_account_id: 20,
            previous_expires_at: "2026-11-16 04:59:59",
            new_expires_at: "2026-12-16 04:59:59",
            previous_subscription_expires_at: "2026-11-14",
            state_before_json: null,
            state_after_json: null,
        },
        subscription: {
            platform_account_id: 20,
            expires_at: "2026-12-15",
            status: "active",
            is_attended: 0,
            expiration_hidden_at: null,
        },
        accounts: [fixtures().after.accounts[1]],
        successors: [{
            id: 8,
            previous_account_id: 20,
            new_account_id: 20,
            previous_expires_at: "2026-12-16 04:59:59",
            reversed_at: "2026-12-05 17:02:18",
            state_before_json: {
                subscription: { ...fixtures().after.subscription, expires_at: "2026-12-15", platform_account_id: 20 },
                accounts: [{ ...fixtures().after.accounts[1] }],
            },
        }],
    });

    await assert.rejects(
        reverseSubscriptionRenewal({ conn, renewalLogId: 7, actorUserId: 5 }),
        (error) => error.status === 409 && /evidencia suficiente/i.test(error.message),
    );
    assert.equal(calls.some(({ statement }) => statement.startsWith("INSERT INTO wallet_transactions")), false);
});
