const test = require("node:test");
const assert = require("node:assert/strict");
const { simpleParser } = require("mailparser");
const { fetchCrunchyrollApprovalFromGmail, __test } = require("../src/services/crunchyrollApprovalService");

test("Crunchyroll confirmation accepts only HTTPS links on official subdomains", () => {
    assert.equal(__test.getSafeCrunchyrollUrl("https://www.crunchyroll.com/confirm"), "https://www.crunchyroll.com/confirm");
    assert.equal(__test.getSafeCrunchyrollUrl("https://click.email.crunchyroll.com/a"), "https://click.email.crunchyroll.com/a");
    assert.equal(__test.getSafeCrunchyrollUrl("http://www.crunchyroll.com/confirm"), "");
    assert.equal(__test.getSafeCrunchyrollUrl("https://crunchyroll.com.evil.example/confirm"), "");
    assert.equal(__test.getSafeCrunchyrollUrl("https://user@crunchyroll.com/confirm"), "");
    assert.equal(__test.getSafeCrunchyrollUrl("https://127.0.0.1/confirm"), "");
});

test("approval parser selects only the official 'Esto fui yo' action", () => {
    const link = __test.findCrunchyrollConfirmationLink({
        html: '<a href="https://www.crunchyroll.com/security/reject">Esto no fui yo</a><a href="https://www.crunchyroll.com/security/confirm">ESTO FUI YO</a>',
        text: "",
    });
    assert.equal(link, "https://www.crunchyroll.com/security/confirm");
    assert.equal(__test.isCrunchyrollSignInSubject("Confirma tu nuevo inicio de sesión en Crunchyroll"), true);
    assert.equal(__test.isCrunchyrollSignInSubject("Tu código de Crunchyroll"), false);
    assert.equal(__test.isCrunchyrollSender([{ address: "no-reply@email.crunchyroll.com" }]), true);
    assert.equal(__test.isCrunchyrollSender([{ address: "no-reply@crunchyroll.com.evil.test" }]), false);
    assert.equal(__test.isCrunchyrollAuthenticatedEmail(new Map([[
        "authentication-results",
        "mx.google.com; dmarc=pass header.from=crunchyroll.com",
    ]])), true);
    assert.equal(__test.isCrunchyrollAuthenticatedEmail(new Map([[
        "authentication-results",
        "mx.google.com; dmarc=fail header.from=crunchyroll.com",
    ]])), false);
});

test("authentication check accepts the real Gmail parser header representation", async () => {
    const eol = "\r\n";
    const parsed = await simpleParser([
        "From: notice@crunchyroll.com",
        "To: customer@example.test",
        "Authentication-Results: mx.google.com; dmarc=pass header.from=crunchyroll.com",
        "",
        "Fixture only",
    ].join(eol));
    assert.equal(__test.isCrunchyrollAuthenticatedEmail(parsed.headers), true);
});

test("confirmation follows approved redirects and stops before an external host", async () => {
    const visited = [];
    const request = { get: async (url) => {
        visited.push(url);
        if (visited.length === 1) return { status: 302, headers: { location: "/security/confirmed" } };
        return { status: 200, headers: {}, data: "" };
    } };
    const result = await __test.clickCrunchyrollConfirmation("https://www.crunchyroll.com/security/start", request);
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(visited, [
        "https://www.crunchyroll.com/security/start",
        "https://www.crunchyroll.com/security/confirmed",
    ]);

    let requests = 0;
    const unsafe = await __test.clickCrunchyrollConfirmation("https://www.crunchyroll.com/security/start", {
        get: async () => { requests += 1; return { status: 302, headers: { location: "https://attacker.example/" } }; },
    });
    assert.deepEqual(unsafe, { ok: false, status: "unsafe_approval_redirect" });
    assert.equal(requests, 1);
});

test("only a recent official message sent to the purchased account is clicked", async () => {
    const calls = [];
    const emailDate = new Date();
    const message = {
        attributes: { uid: 19, date: emailDate },
        parts: [{ which: "HEADER.FIELDS (FROM TO SUBJECT DATE)", body: {
            from: ["Crunchyroll <no-reply@email.crunchyroll.com>"],
            to: ["customer@example.test"],
            subject: ["Confirma tu nuevo inicio de sesión en Crunchyroll"],
        } }],
    };
    const conn = {
        openBox: async (box) => calls.push({ box }),
        search: async (criteria, options) => {
            calls.push({ criteria, options });
            return criteria[0]?.[0] === "UID" ? [{ parts: [{ which: "", body: "fixture" }] }] : [message];
        },
        end: async () => calls.push({ closed: true }),
    };
    const result = await fetchCrunchyrollApprovalFromGmail({ toEmail: "customer@example.test", dependencies: {
        getImapConfig: () => ({}),
        connect: async () => conn,
        parse: async () => ({
            from: { value: [{ address: "no-reply@email.crunchyroll.com" }] },
            to: { value: [{ address: "customer@example.test" }] },
            subject: "Confirma tu nuevo inicio de sesión en Crunchyroll",
            headers: new Map([["authentication-results", "mx.google.com; dmarc=pass header.from=crunchyroll.com"]]),
            html: '<a href="https://www.crunchyroll.com/security/confirm">Esto fui yo</a>',
        }),
        http: { get: async () => ({ status: 200, headers: {}, data: "" }) },
    } });
    assert.equal(result.ok, true);
    assert.equal(result.type, "approval");
    assert.equal(result.emailDate, emailDate);
    assert.ok(calls.some(({ options }) => options?.markSeen === false));
    assert.ok(calls.some(({ closed }) => closed === true));
});

test("approval does not click a message sent by a non-Crunchyroll domain", async () => {
    let clicked = false;
    const conn = {
        openBox: async () => {},
        search: async (criteria) => criteria[0]?.[0] === "UID" ? [{ parts: [{ which: "", body: "fixture" }] }] : [{
            attributes: { uid: 20, date: new Date() },
            parts: [{ which: "HEADER", body: { from: ["Crunchyroll <notice@crunchyroll.com.evil.test>"],
                to: ["customer@example.test"], subject: ["Confirma tu nuevo inicio de sesión en Crunchyroll"] } }],
        }],
        end: async () => {},
    };
    const result = await fetchCrunchyrollApprovalFromGmail({ toEmail: "customer@example.test", dependencies: {
        getImapConfig: () => ({}), connect: async () => conn,
        http: { get: async () => { clicked = true; return { status: 200 }; } },
    } });
    assert.equal(result.status, "crunchyroll_approval_not_found");
    assert.equal(clicked, false);
});
