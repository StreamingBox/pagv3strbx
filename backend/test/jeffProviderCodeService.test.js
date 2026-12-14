const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");

const {
    extractJeffProviderCode,
    fetchCodeFromJeffProvider,
    __test: jeffProviderTest,
} = require("../src/services/jeffProviderCodeService");
const {
    getJeffProviderConfigForSlug,
} = require("../src/config/jeffProvider");

test("extracts a spaced PIN from the provider inbox", () => {
    const html = `
        <main>
            <section id="recent-code">
                <h2>Codigo para Netflix</h2>
                <strong>1 0 9 4</strong>
            </section>
        </main>
    `;

    assert.equal(extractJeffProviderCode(html), "1094");
});

test("extracts a PIN stored in an input value", () => {
    const html = `<input id="verification-code" value="6 3 6 7" />`;

    assert.equal(extractJeffProviderCode(html), "6367");
});

test("Netflix login extraction skips six-digit codes and keeps searching for four", () => {
    const html = `
        <section id="verification-code"><strong>1 2 3 4 5 6</strong></section>
        <section id="verification-code"><strong>8 0 4 2</strong></section>
    `;

    assert.equal(extractJeffProviderCode(html, { expectedLength: 4 }), "8042");
    assert.equal(extractJeffProviderCode(`<div id="verification-code">1 2 3 4 5 6</div>`, { expectedLength: 4 }), "");
});

test("prefers the explicit Netflix API login code while preserving the legacy code path", () => {
    const html = `
        <section id="verification-code">Código de Inicio: 8042</section>
        <p>Código Netflix (API): <strong>4 8 2 6</strong></p>
    `;

    assert.equal(extractJeffProviderCode(html, { expectedLength: 4 }), "4826");
    assert.equal(extractJeffProviderCode(`<section id="verification-code">Código de Inicio: 8042</section>`, { expectedLength: 4 }), "8042");
});

test("ignores a six-digit Netflix API value and falls back to a four-digit login code", () => {
    const html = `
        <p>Código Netflix (API): 123456</p>
        <section id="verification-code">Código de Inicio: 8042</section>
    `;

    assert.equal(extractJeffProviderCode(html, { expectedLength: 4 }), "8042");
});

test("does not mistake dates for provider codes", () => {
    const html = `
        <main>
            <p>Fecha de consulta: 22/08/2026</p>
            <p>No hay codigo disponible.</p>
        </main>
    `;

    assert.equal(extractJeffProviderCode(html), "");
});

test("accepts a valid code that looks like a calendar year when explicitly labeled", () => {
    const html = `
        <h1>Ingresa este código para ver Netflix en tu dispositivo</h1>
        <p>Código de acceso temporal: <strong>2023</strong></p>
    `;

    assert.equal(extractJeffProviderCode(html), "2023");
});

test("never returns the zero placeholder as a provider code", () => {
    const html = `<div id="verification-code">0000</div><p>Código aún no disponible</p>`;

    assert.equal(extractJeffProviderCode(html), "");
});

test("prefers the code after the Netflix instruction over date digits", () => {
    const html = `
        <main>
            <p>Fecha: Wed, 9 Sep 2026 23:24:14 +0000</p>
            <h1>Ingresa este código para iniciar sesión</h1>
            <div>4497</div>
        </main>
    `;

    assert.equal(extractJeffProviderCode(html), "4497");
});

test("reads the direct temporary code page returned by the provider inbox", () => {
    const html = `
        <main>
            <h1>Zona de Emails</h1>
            <p>Copiar el código y pégalo donde te lo pida la plataforma.</p>
            <section><span>Código</span><strong>5 6 0 1</strong></section>
        </main>
    `;

    assert.equal(jeffProviderTest.extractJeffTemporaryCode(html), "5601");
    assert.equal(jeffProviderTest.extractJeffTemporaryCode("<p>Fecha: 12/12/2026. Código 5601</p>"), "");
});

test("encuentra el correo temporal de Jeff y valida el enlace Obtener código de Netflix", () => {
    const html = `
        <article class="email-card">
            <div>Asunto: Tu código de acceso temporal de Netflix</div>
            <a href="/user-panel/email/123" aria-label="Ver correo"><span class="icon-eye"></span></a>
        </article>
    `;

    const links = jeffProviderTest.findJeffTemporaryMessageLinks(
        html,
        "https://proveedores-jeff.store/v1/user-panel/inbox?email=cliente%40ejemplo.com"
    );
    assert.deepEqual(links, [{
        method: "GET",
        url: "https://proveedores-jeff.store/user-panel/email/123",
        index: 0,
        preferred: 0,
    }]);
    assert.deepEqual(
        jeffProviderTest.extractJeffTemporaryAction(
            `<a href="https://www.netflix.com/account/travel/verify?nf_token=abc">Obtener código</a>`,
            "https://proveedores-jeff.store/v1/user-panel/email/123"
        ),
        { method: "GET", url: "https://www.netflix.com/account/travel/verify?nf_token=abc" }
    );
    assert.deepEqual(
        jeffProviderTest.extractJeffTemporaryAction(
            `<button data-url="https://www.netflix.com/account/travel/verify?nf_token=button-token">Continuar</button>`,
            "https://proveedores-jeff.store/v1/user-panel/email/123"
        ),
        { method: "GET", url: "https://www.netflix.com/account/travel/verify?nf_token=button-token" }
    );
    assert.equal(
        jeffProviderTest.safeNetflixTemporaryUrl(
            "https://evil.example/account/travel/verify?nf_token=abc",
            "https://proveedores-jeff.store/v1/user-panel/email/123"
        ),
        ""
    );
});

test("does not report a provider error when the inbox has no recent code", async () => {
    const originalRequest = axios.request;
    axios.request = async (options) => {
        if (options.method === "GET" && options.url.endsWith("/app-login")) {
            return { status: 200, headers: {}, data: `<form action="/login" method="post"><input name="phone" /><input name="password" type="password" /></form>` };
        }
        if (options.method === "POST" && options.url.endsWith("/login")) {
            return { status: 302, headers: { location: "/v1/user-panel/inbox" }, data: "" };
        }
        if (options.method === "GET" && options.url.endsWith("/user-panel/inbox")) {
            return { status: 200, headers: {}, data: `<form action="/v1/user-panel/inbox_client" method="post"><input name="correo_buscar" /></form>` };
        }
        if (options.method === "POST" && options.url.endsWith("/user-panel/inbox_client")) {
            return { status: 200, headers: {}, data: `<p>Un nuevo dispositivo está usando tu cuenta. No hay código todavía.</p>` };
        }
        throw new Error(`Unexpected request: ${options.method} ${options.url}`);
    };

    try {
        const result = await fetchCodeFromJeffProvider({
            email: "cliente@ejemplo.com",
            config: {
                enabled: true,
                baseUrl: "https://proveedores-jeff.store/v1",
                username: "provider-user",
                password: "provider-pass",
                timeoutMs: 5000,
                loginPath: "/app-login",
                inboxPath: "/user-panel/inbox",
            },
        });
        assert.equal(result.ok, false);
        assert.equal(result.status, "provider_code_not_found");
    } finally {
        axios.request = originalRequest;
    }
});

test("classifies provider timeouts separately from unavailable errors", async () => {
    const originalRequest = axios.request;
    axios.request = async () => {
        const error = new Error("socket timed out");
        error.code = "ETIMEDOUT";
        throw error;
    };

    try {
        const result = await fetchCodeFromJeffProvider({
            email: "cliente@ejemplo.com",
            config: {
                enabled: true,
                baseUrl: "https://proveedores-jeff.store/v1",
                username: "provider-user",
                password: "provider-pass",
                timeoutMs: 5,
                loginPath: "/app-login",
                inboxPath: "/user-panel/inbox",
            },
        });
        assert.equal(result.status, "provider_timeout");
    } finally {
        axios.request = originalRequest;
    }
});

test("provider remains disabled unless the slug and credentials are configured", () => {
    const base = getJeffProviderConfigForSlug("netflix", {
        JEFF_PROVIDER_PLATFORM_SLUGS: "",
        JEFF_PROVIDER_USERNAME: "user",
        JEFF_PROVIDER_PASSWORD: "pass",
    });
    const enabled = getJeffProviderConfigForSlug("netflix", {
        JEFF_PROVIDER_PLATFORM_SLUGS: "netflix",
        JEFF_PROVIDER_USERNAME: "user",
        JEFF_PROVIDER_PASSWORD: "pass",
    });

    assert.equal(base.requested, false);
    assert.equal(base.enabled, false);
    assert.equal(enabled.requested, true);
    assert.equal(enabled.enabled, true);
});

test("permite el tiempo necesario para una búsqueda lenta de Jeff sin quitar el límite", () => {
    const configured = getJeffProviderConfigForSlug("netflix", {
        JEFF_PROVIDER_PLATFORM_SLUGS: "netflix",
        JEFF_PROVIDER_USERNAME: "user",
        JEFF_PROVIDER_PASSWORD: "pass",
        JEFF_PROVIDER_TIMEOUT_MS: "45000",
    });
    const capped = getJeffProviderConfigForSlug("netflix", {
        JEFF_PROVIDER_PLATFORM_SLUGS: "netflix",
        JEFF_PROVIDER_USERNAME: "user",
        JEFF_PROVIDER_PASSWORD: "pass",
        JEFF_PROVIDER_TIMEOUT_MS: "120000",
    });

    assert.equal(configured.timeoutMs, 45000);
    assert.equal(capped.timeoutMs, 60000);
});

test("Jeff no entrega seis dígitos para Netflix Inicio y sigue buscando cuatro", async () => {
    const originalRequest = axios.request;
    let searchHtml = `
        <section id="verification-code"><strong>1 2 3 4 5 6</strong></section>
        <section id="verification-code"><strong>8 0 4 2</strong></section>
    `;
    axios.request = async (options) => {
        if (options.method === "GET" && options.url.endsWith("/app-login")) {
            return { status: 200, headers: {}, data: `<form action="/login" method="post"><input name="phone" /><input name="password" type="password" /></form>` };
        }
        if (options.method === "POST" && options.url.endsWith("/login")) {
            return { status: 302, headers: { location: "/v1/user-panel/inbox" }, data: "" };
        }
        if (options.method === "GET" && options.url.endsWith("/user-panel/inbox")) {
            return { status: 200, headers: {}, data: `<form action="/v1/user-panel/inbox_client" method="post"><input name="correo_buscar" /></form>` };
        }
        if (options.method === "POST" && options.url.endsWith("/user-panel/inbox_client")) {
            return { status: 200, headers: {}, data: searchHtml };
        }
        throw new Error(`Unexpected request: ${options.method} ${options.url}`);
    };

    try {
        const config = {
            enabled: true,
            slug: "netflix",
            baseUrl: "https://proveedores-jeff.store/v1",
            username: "provider-user",
            password: "provider-pass",
            timeoutMs: 5000,
            loginPath: "/app-login",
            inboxPath: "/user-panel/inbox",
        };
        const result = await fetchCodeFromJeffProvider({ email: "cliente@ejemplo.com", config });
        assert.equal(result.code, "8042");

        searchHtml = `<section id="verification-code"><strong>1 2 3 4 5 6</strong></section>`;
        const sixDigitOnly = await fetchCodeFromJeffProvider({ email: "cliente@ejemplo.com", config });
        assert.equal(sixDigitOnly.ok, false);
        assert.equal(sixDigitOnly.status, "provider_code_not_found");
    } finally {
        axios.request = originalRequest;
    }
});

test("logs in, keeps the session cookie, searches by email and returns the provider code", async () => {
    const originalRequest = axios.request;
    const calls = [];

    axios.request = async (options) => {
        calls.push(options);
        if (options.method === "GET" && options.url.endsWith("/app-login")) {
            return {
                status: 200,
                headers: { "set-cookie": ["session=test-session; Path=/; HttpOnly"] },
                data: `
                    <form action="./app-backend/new-login.php" method="post">
                        <input type="hidden" name="csrf" value="token" />
                        <input name="phone" />
                        <input name="password" type="password" />
                    </form>
                `,
            };
        }
        if (options.method === "POST" && options.url.endsWith("/app-backend/new-login.php")) {
            return { status: 302, headers: { location: "/v1/user-panel/inbox" }, data: "" };
        }
        if (options.method === "GET" && options.url.endsWith("/user-panel/inbox")) {
            assert.match(options.headers.Cookie, /session=test-session/);
            return {
                status: 200,
                headers: {},
                data: `
                    <form action="/v1/user-panel/inbox" method="get">
                        <input type="search" name="email" />
                    </form>
                `,
            };
        }
        if (options.method === "GET" && options.url.includes("email=cliente%40ejemplo.com")) {
            assert.match(options.headers.Cookie, /session=test-session/);
            return {
                status: 200,
                headers: {},
                data: `<section><h2>Código Netflix (API):</h2><strong>4 8 2 6</strong></section>`,
            };
        }
        throw new Error(`Unexpected request: ${options.method} ${options.url}`);
    };

    try {
        const result = await fetchCodeFromJeffProvider({
            email: "cliente@ejemplo.com",
            config: {
                enabled: true,
                baseUrl: "https://proveedores-jeff.store/v1",
                username: "provider-user",
                password: "provider-pass",
                timeoutMs: 5000,
                loginPath: "/app-login",
                inboxPath: "/user-panel/inbox",
                searchPath: "",
                searchField: "email",
            },
        });

        assert.deepEqual(result, {
            ok: true,
            type: "code",
            code: "4826",
            source: "jeff_provider",
        });
        assert.equal(calls[0].url, "https://proveedores-jeff.store/v1/app-login");
        assert.equal(calls.length, 5);
        assert.match(calls[1].data, /phone=provider-user/);
        assert.match(calls[1].data, /password=provider-pass/);
        assert.match(calls[1].data, /csrf=token/);
    } finally {
        axios.request = originalRequest;
    }
});

test("Jeff prioriza el correo y Obtener código sobre dígitos obsoletos del resultado de búsqueda", async () => {
    const originalRequest = axios.request;
    const calls = [];

    axios.request = async (options) => {
        calls.push(options);
        if (options.method === "GET" && options.url.endsWith("/app-login")) {
            return {
                status: 200,
                headers: { "set-cookie": ["session=temp-session; Path=/; HttpOnly"] },
                data: `<form action="./app-backend/new-login.php" method="post"><input name="phone" /><input name="password" type="password" /></form>`,
            };
        }
        if (options.method === "POST" && options.url.endsWith("/app-backend/new-login.php")) {
            return { status: 302, headers: { location: "/v1/user-panel/inbox" }, data: "" };
        }
        if (options.method === "GET" && options.url.endsWith("/user-panel/inbox")) {
            assert.match(options.headers.Cookie, /session=temp-session/);
            return {
                status: 200,
                headers: {},
                data: `<form action="/v1/user-panel/inbox" method="get"><input type="search" name="email" /></form>`,
            };
        }
        if (options.method === "GET" && options.url.includes("email=cliente%40ejemplo.com")) {
            assert.match(options.headers.Cookie, /session=temp-session/);
            return {
                status: 200,
                headers: {},
                data: `
                    <article class="email-card">
                        <div>Asunto: Tu código de acceso temporal de Netflix</div>
                        <div class="snippet">Copiar el código y pégalo donde te lo pida la plataforma: 8237</div>
                        <a href="/v1/user-panel/email/123" aria-label="Ver correo"><span class="icon-eye"></span></a>
                    </article>
                `,
            };
        }
        if (options.method === "GET" && options.url.endsWith("/user-panel/email/123")) {
            assert.match(options.headers.Cookie, /session=temp-session/);
            return {
                status: 200,
                headers: {},
                data: `<div>Tu código de acceso temporal de Netflix</div><a href="https://www.netflix.com/account/travel/verify?nf_token=jeff-temp">Obtener código</a>`,
            };
        }
        if (options.method === "GET" && options.url.startsWith("https://www.netflix.com/account/travel/verify")) {
            assert.match(options.headers.Referer, /proveedores-jeff\.store/);
            return {
                status: 200,
                headers: {},
                data: `
                    <h1>Usa este código para ver Netflix en tu dispositivo</h1>
                    <p>Ingresa este código en el dispositivo solicitante para obtener acceso temporal.</p>
                    <strong>4145</strong>
                    <p>Este código vence después de 15 minutos.</p>
                `,
            };
        }
        throw new Error(`Unexpected request: ${options.method} ${options.url}`);
    };

    try {
        const result = await fetchCodeFromJeffProvider({
            email: "cliente@ejemplo.com",
            action: "temporary",
            config: {
                enabled: true,
                baseUrl: "https://proveedores-jeff.store/v1",
                username: "provider-user",
                password: "provider-pass",
                timeoutMs: 5000,
                loginPath: "/app-login",
                inboxPath: "/user-panel/inbox",
                searchPath: "",
                searchField: "email",
            },
        });

        assert.deepEqual(result, {
            ok: true,
            type: "code",
            code: "4145",
            source: "jeff_provider",
        });
        assert.equal(calls.length, 7);
    } finally {
        axios.request = originalRequest;
    }
});

test("Jeff acepta el código temporal directo en la bandeja nueva sin abrir un mensaje", async () => {
    const originalRequest = axios.request;
    const calls = [];

    axios.request = async (options) => {
        calls.push(options);
        if (options.method === "GET" && options.url.endsWith("/app-login")) {
            return {
                status: 200,
                headers: { "set-cookie": ["session=direct-code-session; Path=/; HttpOnly"] },
                data: `<form action="/login" method="post"><input name="phone" /><input name="password" type="password" /></form>`,
            };
        }
        if (options.method === "POST" && options.url.endsWith("/login")) {
            return { status: 302, headers: { location: "/v1/user-panel/inbox" }, data: "" };
        }
        if (options.method === "GET" && options.url.endsWith("/user-panel/inbox")) {
            return { status: 200, headers: {}, data: `<form action="/v1/user-panel/inbox" method="get"><input name="email" /></form>` };
        }
        if (options.method === "GET" && options.url.includes("email=cliente%40ejemplo.com")) {
            return {
                status: 200,
                headers: {},
                data: `<main><h1>Zona de Emails</h1><p>Copiar el código y pégalo donde te lo pida la plataforma.</p><section><span>Código</span><strong>5 6 0 1</strong></section></main>`,
            };
        }
        throw new Error(`Unexpected request: ${options.method} ${options.url}`);
    };

    try {
        const result = await fetchCodeFromJeffProvider({
            email: "cliente@ejemplo.com",
            action: "temporary",
            config: {
                enabled: true,
                slug: "netflix",
                baseUrl: "https://proveedores-jeff.store/v1",
                username: "provider-user",
                password: "provider-pass",
                timeoutMs: 5000,
                loginPath: "/app-login",
                inboxPath: "/user-panel/inbox",
            },
        });

        assert.deepEqual(result, {
            ok: true,
            type: "code",
            code: "5601",
            source: "jeff_provider",
        });
        assert.equal(calls.length, 5);
    } finally {
        axios.request = originalRequest;
    }
});
