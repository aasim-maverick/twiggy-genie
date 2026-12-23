import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleWellKnown } from "@/api/well-known";
import { redirectUriMatches, redirectUriProblem } from "@/services/oauth";
import { fetchClientDocument, isClientDocumentUrl, isPublicAddress } from "@/services/security/client-document";
import { createTestApi, evalSession, type TestApi } from "../helpers/api";
import { rawMcp } from "../helpers/mcp";
import {
  approve,
  authorizeParams,
  CALLBACK,
  connectApp,
  form,
  pkce,
  registerApp,
  signedIn,
  SITE,
  type Tokens,
} from "../helpers/oauth";

let api: TestApi;
beforeEach(async () => {
  api = await createTestApi();
});
afterEach(() => api.close());

const listTools = (token: string | null) => rawMcp(api, token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
const review = (params: Record<string, string>, cookie?: string) =>
  api.call("GET", `/api/oauth/authorize/request?${new URLSearchParams(params)}`, { cookie });
const minutes = (n: number) => {
  api.clock.now = new Date(api.clock.now.getTime() + n * 60_000);
};

describe("discovery: an assistant that knows only the /mcp address finds everything else", () => {
  it("answers 401 at /mcp with a pointer to the protected-resource document", async () => {
    const res = await listTools(null);
    expect(res.status).toBe(401);
    const challenge = res.headers.get("www-authenticate")!;
    expect(challenge).toContain(`resource_metadata="${SITE}/.well-known/oauth-protected-resource/mcp"`);
    expect(challenge).toContain('scope="twiggy:order"');
  });

  it("serves the protected-resource document, at both addresses clients try", async () => {
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const res = handleWellKnown(new Request(SITE + path));
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(await res.json()).toMatchObject({
        resource: `${SITE}/mcp`,
        authorization_servers: [SITE],
        scopes_supported: ["twiggy:order"],
      });
    }
  });

  it("serves the authorization-server document with PKCE S256 and every endpoint", async () => {
    const res = handleWellKnown(new Request(`${SITE}/.well-known/oauth-authorization-server`));
    expect(await res.json()).toMatchObject({
      issuer: SITE,
      authorization_endpoint: `${SITE}/oauth/authorize`,
      token_endpoint: `${SITE}/api/oauth/token`,
      registration_endpoint: `${SITE}/api/oauth/register`,
      revocation_endpoint: `${SITE}/api/oauth/revoke`,
      code_challenge_methods_supported: ["S256"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      client_id_metadata_document_supported: true,
    });
    expect(handleWellKnown(new Request(`${SITE}/.well-known/security.txt`)).status).toBe(404);
    expect(
      handleWellKnown(new Request(`${SITE}/.well-known/oauth-authorization-server`, { method: "OPTIONS" })).status,
    ).toBe(204);
  });

  it("uses the address the caller used, also behind a proxy", async () => {
    const res = handleWellKnown(
      new Request("http://10.0.0.5:3000/.well-known/oauth-authorization-server", {
        headers: { "x-forwarded-host": "twiggy.example", "x-forwarded-proto": "https" },
      }),
    );
    expect(((await res.json()) as { issuer: string }).issuer).toBe("https://twiggy.example");
  });
});

describe("registration: an app introduces itself", () => {
  it("gives a public client an id and no secret", async () => {
    const res = await api.call("POST", "/api/oauth/register", {
      json: { client_name: "Claude", redirect_uris: [CALLBACK] },
      headers: { origin: "https://some-web-client.example" },
    });
    expect(res.status).toBe(201);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.client_id).toMatch(/^twc_/);
    expect(body).toMatchObject({
      client_name: "Claude",
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
    });
    expect(body.client_secret).toBeUndefined();
  });

  it("gives a confidential client a secret, once", async () => {
    const client = await registerApp(api, { token_endpoint_auth_method: "client_secret_post" });
    expect(client.client_secret).toMatch(/^twg_ocs_/);
  });

  it("refuses redirect addresses that could be used to steal a code or run script", async () => {
    for (const uri of [
      "javascript:alert(1)",
      "data:text/html,<script>1</script>",
      "http://evil.example/callback", // plain http off this computer
      "https://ok.example/cb#fragment",
      "https://user:pass@ok.example/cb",
      "/relative",
      "",
    ]) {
      const res = await api.call("POST", "/api/oauth/register", { json: { redirect_uris: [uri] } });
      expect(res.status, uri).toBe(400);
      expect(((await res.json()) as { error: string }).error, uri).toBe("invalid_redirect_uri");
    }
    expect((await api.call("POST", "/api/oauth/register", { json: { redirect_uris: [] } })).status).toBe(400);
    expect((await api.call("POST", "/api/oauth/register", { body: "not json" })).status).toBe(400);
  });

  it("accepts https, localhost on any port, and an app's own scheme", () => {
    expect(redirectUriProblem("https://claude.ai/api/mcp/auth_callback")).toBeNull();
    expect(redirectUriProblem("http://localhost:33418/callback")).toBeNull();
    expect(redirectUriProblem("http://127.0.0.1/callback")).toBeNull();
    expect(redirectUriProblem("cursor://anysphere.cursor-mcp/oauth/callback")).toBeNull();
    expect(redirectUriProblem("http://localhost.evil.example/callback")).not.toBeNull();
  });

  it("matches redirect addresses exactly, except the port of a localhost address", () => {
    const registered = ["https://a.example/cb", "http://127.0.0.1/callback"];
    expect(redirectUriMatches(registered, "https://a.example/cb")).toBe(true);
    expect(redirectUriMatches(registered, "https://a.example/cb/")).toBe(false);
    expect(redirectUriMatches(registered, "https://a.example/cb?x=1")).toBe(false);
    expect(redirectUriMatches(registered, "https://a.example.evil.example/cb")).toBe(false);
    expect(redirectUriMatches(registered, "http://127.0.0.1:51234/callback")).toBe(true);
    expect(redirectUriMatches(registered, "http://127.0.0.1:51234/other")).toBe(false);
    expect(redirectUriMatches(registered, "http://localhost:51234/callback")).toBe(false);
  });

  it("strips characters from a name that could make it display as something else", async () => {
    const client = (await registerApp(api, { client_name: "Clau\u202Ede\u0000  " })) as unknown as {
      client_name: string;
    };
    expect(client.client_name).toBe("Claude");
  });
});

describe("the authorization request, as the consent page sees it", () => {
  it("describes the app and says who is signed in", async () => {
    const client = await registerApp(api, { client_name: "Claude" });
    const params = authorizeParams(client, pkce().challenge);

    const anonymous = (await (await review(params)).json()) as Record<string, unknown>;
    expect(anonymous).toMatchObject({
      status: "ready",
      app: { name: "Claude", returns_to: "assistant.example", identified_by: "registration" },
      scope: "twiggy:order",
      resource: `${SITE}/mcp`,
      account: null,
    });

    const cookie = await signedIn(api);
    const known = (await (await review(params, cookie)).json()) as { account: Record<string, unknown> };
    expect(known.account).toMatchObject({ name: "Asha", email: "asha@example.com", is_guest: false });
  });

  it("shows the error here, and sends the user nowhere, when the app or its return address is not genuine", async () => {
    const client = await registerApp(api);
    const { challenge } = pkce();
    const cases: Array<[Record<string, string>, string]> = [
      [authorizeParams({ client_id: "twc_nobody" }, challenge), "invalid_client"],
      [authorizeParams(client, challenge, { redirect_uri: "https://evil.example/steal" }), "invalid_request"],
      [authorizeParams(client, challenge, { client_id: "" }), "invalid_request"],
    ];
    for (const [params, error] of cases) {
      const body = (await (await review(params)).json()) as Record<string, unknown>;
      expect(body).toMatchObject({ status: "error", error, redirect_to: null });
    }
  });

  it("sends other errors back to the app, with its state", async () => {
    const client = await registerApp(api);
    const { challenge } = pkce();
    const cases: Array<[Record<string, string>, string]> = [
      [authorizeParams(client, challenge, { response_type: "token" }), "unsupported_response_type"],
      [authorizeParams(client, "", {}), "invalid_request"], // no PKCE
      [authorizeParams(client, challenge, { code_challenge_method: "plain" }), "invalid_request"],
      [authorizeParams(client, challenge, { resource: "https://another-server.example/mcp" }), "invalid_target"],
    ];
    for (const [params, error] of cases) {
      const body = (await (await review(params)).json()) as { status: string; redirect_to: string };
      expect(body.status).toBe("error");
      const back = new URL(body.redirect_to);
      expect(back.origin + back.pathname).toBe(CALLBACK);
      expect(back.searchParams.get("error")).toBe(error);
      expect(back.searchParams.get("state")).toBe("state-123");
      expect(back.searchParams.get("iss")).toBe(SITE);
    }
  });
});

describe("the decision: only a signed-in person, on this site, can say yes", () => {
  it("needs a browser session: no cookie, an eval token and an OAuth token are all refused", async () => {
    const cookie = await signedIn(api);
    const { client, tokens } = await connectApp(api, cookie);
    const request = authorizeParams(client, pkce().challenge);
    const body = { json: { approve: true, request } };

    expect((await api.call("POST", "/api/oauth/authorize/decision", body)).status).toBe(401);
    const evalUser = await evalSession(api);
    expect((await api.call("POST", "/api/oauth/authorize/decision", { ...body, bearer: evalUser.token })).status).toBe(
      401,
    );
    expect(
      (await api.call("POST", "/api/oauth/authorize/decision", { ...body, bearer: tokens.access_token })).status,
    ).toBe(401);
  });

  it("refuses a decision posted from another website (CSRF)", async () => {
    const cookie = await signedIn(api);
    const client = await registerApp(api);
    const res = await api.call("POST", "/api/oauth/authorize/decision", {
      cookie,
      json: { approve: true, request: authorizeParams(client, pkce().challenge) },
      headers: { origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("CROSS_ORIGIN_BLOCKED");
  });

  it("returns a code with the app's state when approved, and access_denied when not", async () => {
    const cookie = await signedIn(api);
    const client = await registerApp(api);
    const request = authorizeParams(client, pkce().challenge);

    const yes = await api.call("POST", "/api/oauth/authorize/decision", { cookie, json: { approve: true, request } });
    const approved = new URL(((await yes.json()) as { redirect_to: string }).redirect_to);
    expect(approved.origin + approved.pathname).toBe(CALLBACK);
    expect(approved.searchParams.get("code")).toMatch(/^twg_oac_/);
    expect(approved.searchParams.get("state")).toBe("state-123");
    expect(approved.searchParams.get("iss")).toBe(SITE);

    const no = await api.call("POST", "/api/oauth/authorize/decision", { cookie, json: { approve: false, request } });
    const denied = new URL(((await no.json()) as { redirect_to: string }).redirect_to);
    expect(denied.searchParams.get("error")).toBe("access_denied");
    expect(denied.searchParams.get("code")).toBeNull();
  });

  it("re-checks the request: a tampered return address is refused even with a valid session", async () => {
    const cookie = await signedIn(api);
    const client = await registerApp(api);
    const request = authorizeParams(client, pkce().challenge, { redirect_uri: "https://evil.example/steal" });
    const res = await api.call("POST", "/api/oauth/authorize/decision", { cookie, json: { approve: true, request } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("AUTHORIZATION_REQUEST_INVALID");
  });
});

describe("exchanging the code", () => {
  const exchange = (fields: Record<string, string>) =>
    form(api, "/api/oauth/token", { grant_type: "authorization_code", redirect_uri: CALLBACK, ...fields });

  it("gives tokens that open /mcp as the user who approved, and nothing else", async () => {
    const cookie = await signedIn(api);
    const { tokens } = await connectApp(api, cookie);
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "twiggy:order" });
    expect(tokens.access_token).toMatch(/^twg_oat_/);

    const profile = await rawMcp(api, tokens.access_token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_profile", arguments: {} },
    });
    expect(profile.status).toBe(200);
    expect(JSON.stringify(await profile.json())).toContain("Koramangala");

    // The token is for /mcp. The REST API does not take it, so an app cannot edit the profile or mint tokens with it.
    for (const [method, path] of [
      ["GET", "/api/me"],
      ["GET", "/api/cart"],
      ["GET", "/api/me/tokens"],
      ["GET", "/api/me/connections"],
    ] as const) {
      expect((await api.call(method, path, { bearer: tokens.access_token })).status, path).toBe(401);
    }
    // And a refresh token is not an access token.
    expect((await listTools(tokens.refresh_token)).status).toBe(401);
  });

  it("refuses the wrong PKCE verifier, and the code is spent by the attempt", async () => {
    const cookie = await signedIn(api);
    const client = await registerApp(api);
    const { verifier, challenge } = pkce();
    const code = await approve(api, cookie, authorizeParams(client, challenge));

    const wrong = await exchange({ code, code_verifier: pkce().verifier, client_id: client.client_id });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ error: "invalid_grant" });
    expect(wrong.headers.get("cache-control")).toBe("no-store");

    const late = await exchange({ code, code_verifier: verifier, client_id: client.client_id });
    expect(late.status).toBe(400);
  });

  it("ends the connection when a code is used a second time", async () => {
    const cookie = await signedIn(api);
    const client = await registerApp(api);
    const { verifier, challenge } = pkce();
    const code = await approve(api, cookie, authorizeParams(client, challenge));
    const fields = { code, code_verifier: verifier, client_id: client.client_id };

    const first = (await (await exchange(fields)).json()) as Tokens;
    expect((await listTools(first.access_token)).status).toBe(200);

    const replay = await exchange(fields);
    expect(replay.status).toBe(400);
    // The code leaked somewhere: what the first use created no longer works either.
    expect((await listTools(first.access_token)).status).toBe(401);
    expect(
      (
        await form(api, "/api/oauth/token", {
          grant_type: "refresh_token",
          refresh_token: first.refresh_token,
          client_id: client.client_id,
        })
      ).status,
    ).toBe(400);
  });

  it("gives exactly one set of tokens when the same code arrives twice at once", async () => {
    const cookie = await signedIn(api);
    const client = await registerApp(api);
    const { verifier, challenge } = pkce();
    const code = await approve(api, cookie, authorizeParams(client, challenge));
    const fields = { code, code_verifier: verifier, client_id: client.client_id };
    const results = await Promise.all([exchange(fields), exchange(fields), exchange(fields)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it("refuses an expired code, another client's code, a changed return address and a missing verifier", async () => {
    const cookie = await signedIn(api);
    const client = await registerApp(api);
    const other = await registerApp(api);

    let p = pkce();
    let code = await approve(api, cookie, authorizeParams(client, p.challenge));
    minutes(3);
    expect(
      await (await exchange({ code, code_verifier: p.verifier, client_id: client.client_id })).json(),
    ).toMatchObject({
      error: "invalid_grant",
      error_description: "The authorization code has expired.",
    });

    p = pkce();
    code = await approve(api, cookie, authorizeParams(client, p.challenge));
    expect((await exchange({ code, code_verifier: p.verifier, client_id: other.client_id })).status).toBe(400);

    p = pkce();
    code = await approve(api, cookie, authorizeParams(client, p.challenge));
    const moved = await exchange({
      code,
      code_verifier: p.verifier,
      client_id: client.client_id,
      redirect_uri: "https://assistant.example/other",
    });
    expect(moved.status).toBe(400);

    p = pkce();
    code = await approve(api, cookie, authorizeParams(client, p.challenge));
    expect(await (await exchange({ code, client_id: client.client_id })).json()).toMatchObject({
      error: "invalid_request",
    });

    expect(
      await (await exchange({ code: "twg_oac_made_up", code_verifier: p.verifier, client_id: "twc_nobody" })).json(),
    ).toMatchObject({
      error: "invalid_client",
    });
    expect(
      await (await form(api, "/api/oauth/token", { grant_type: "password", client_id: client.client_id })).json(),
    ).toMatchObject({
      error: "unsupported_grant_type",
    });
  });

  it("makes a confidential client prove itself, in the body or with HTTP Basic", async () => {
    const cookie = await signedIn(api);
    const client = await registerApp(api, { token_endpoint_auth_method: "client_secret_basic" });
    const basic = (secret: string) => ({
      authorization: `Basic ${Buffer.from(`${client.client_id}:${secret}`).toString("base64")}`,
    });

    let p = pkce();
    let code = await approve(api, cookie, authorizeParams(client, p.challenge));
    const noSecret = await exchange({ code, code_verifier: p.verifier, client_id: client.client_id });
    expect(noSecret.status).toBe(401);
    expect(await noSecret.json()).toMatchObject({ error: "invalid_client" });
    const wrong = await form(
      api,
      "/api/oauth/token",
      { grant_type: "authorization_code", code, code_verifier: p.verifier },
      basic("twg_ocs_wrong"),
    );
    expect(wrong.status).toBe(401);

    // The failed attempts never reached the code, so it is still good for the real client.
    const right = await form(
      api,
      "/api/oauth/token",
      { grant_type: "authorization_code", code, code_verifier: p.verifier },
      basic(client.client_secret!),
    );
    expect(right.status).toBe(200);

    p = pkce();
    code = await approve(api, cookie, authorizeParams(client, p.challenge));
    const inBody = await exchange({
      code,
      code_verifier: p.verifier,
      client_id: client.client_id,
      client_secret: client.client_secret!,
    });
    expect(inBody.status).toBe(200);
  });
});

describe("refresh tokens: used once, replaced every time", () => {
  const refresh = (client_id: string, refresh_token: string) =>
    form(api, "/api/oauth/token", { grant_type: "refresh_token", refresh_token, client_id });

  it("an access token stops working after an hour and the refresh token gets a new pair", async () => {
    const cookie = await signedIn(api);
    const { client, tokens } = await connectApp(api, cookie);
    minutes(61);
    expect((await listTools(tokens.access_token)).status).toBe(401);

    const res = await refresh(client.client_id, tokens.refresh_token);
    expect(res.status).toBe(200);
    const next = (await res.json()) as Tokens;
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
    expect((await listTools(next.access_token)).status).toBe(200);
  });

  it("treats an old refresh token coming back as theft and ends the connection", async () => {
    const cookie = await signedIn(api);
    const { client, tokens } = await connectApp(api, cookie);
    const second = (await (await refresh(client.client_id, tokens.refresh_token)).json()) as Tokens;
    minutes(5);

    const replay = await refresh(client.client_id, tokens.refresh_token);
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: "invalid_grant" });
    // Both holders of the chain are cut off; the user approves again.
    expect((await listTools(second.access_token)).status).toBe(401);
    expect((await refresh(client.client_id, second.refresh_token)).status).toBe(400);
    expect(
      ((await (await api.call("GET", "/api/me/connections", { cookie })).json()) as { connections: unknown[] })
        .connections,
    ).toEqual([]);
  });

  it("does not punish two requests that raced with the same refresh token", async () => {
    const cookie = await signedIn(api);
    const { client, tokens } = await connectApp(api, cookie);
    const [a, b] = await Promise.all([
      refresh(client.client_id, tokens.refresh_token),
      refresh(client.client_id, tokens.refresh_token),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 400]);
    const winner = (await (a.status === 200 ? a : b).json()) as Tokens;
    expect((await listTools(winner.access_token)).status).toBe(200);
  });

  it("refuses a refresh token from another client, and one that has expired", async () => {
    const cookie = await signedIn(api);
    const { tokens } = await connectApp(api, cookie);
    const other = await registerApp(api);
    expect((await refresh(other.client_id, tokens.refresh_token)).status).toBe(400);

    const again = await connectApp(api, cookie);
    minutes(61 * 24 * 60);
    expect(await (await refresh(again.client.client_id, again.tokens.refresh_token)).json()).toMatchObject({
      error: "invalid_grant",
      error_description: "The refresh token has expired.",
    });
  });
});

describe("connected apps: the user can see them and end them", () => {
  it("lists a connection and cuts it off at once", async () => {
    const cookie = await signedIn(api);
    const { client, tokens } = await connectApp(api, cookie, { client_name: "Claude" });

    const listed = (await (await api.call("GET", "/api/me/connections", { cookie })).json()) as {
      connections: Array<{ id: string; app_name: string; returns_to: string }>;
      mcp_url: string;
    };
    expect(listed.mcp_url).toBe(`${SITE}/mcp`);
    expect(listed.connections).toHaveLength(1);
    expect(listed.connections[0]).toMatchObject({ app_name: "Claude", returns_to: "assistant.example" });

    // Someone else cannot disconnect it.
    const stranger = await signedIn(api, "ravi@example.com");
    expect(
      (await api.call("DELETE", `/api/me/connections/${listed.connections[0]!.id}`, { cookie: stranger })).status,
    ).toBe(404);

    expect((await api.call("DELETE", `/api/me/connections/${listed.connections[0]!.id}`, { cookie })).status).toBe(204);
    expect((await listTools(tokens.access_token)).status).toBe(401);
    expect(
      (
        await form(api, "/api/oauth/token", {
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          client_id: client.client_id,
        })
      ).status,
    ).toBe(400);
    expect((await api.call("DELETE", `/api/me/connections/${listed.connections[0]!.id}`, { cookie })).status).toBe(404);
  });

  it("lets the app hand its token back (revocation endpoint)", async () => {
    const cookie = await signedIn(api);
    const { client, tokens } = await connectApp(api, cookie);
    const other = await registerApp(api);

    // Another client cannot revoke it, and is told nothing.
    const foreign = await form(api, "/api/oauth/revoke", { token: tokens.refresh_token, client_id: other.client_id });
    expect(foreign.status).toBe(200);
    expect((await listTools(tokens.access_token)).status).toBe(200);

    const res = await form(api, "/api/oauth/revoke", { token: tokens.refresh_token, client_id: client.client_id });
    expect(res.status).toBe(200);
    expect((await listTools(tokens.access_token)).status).toBe(401);
    expect(
      (await form(api, "/api/oauth/revoke", { token: "twg_ort_never_existed", client_id: client.client_id })).status,
    ).toBe(200);
  });

  it("leaves eval tokens and personal access tokens exactly as they were", async () => {
    const evalUser = await evalSession(api);
    expect((await listTools(evalUser.token)).status).toBe(200);
    const cookie = await signedIn(api);
    const pat = (await (await api.call("POST", "/api/me/tokens", { cookie, json: {} })).json()) as { token: string };
    expect((await listTools(pat.token)).status).toBe(200);
    expect((await api.call("GET", "/api/me", { bearer: pat.token })).status).toBe(200);
  });
});

describe("apps identified by a metadata document (client id is a URL)", () => {
  const APP_URL = "https://assistant.example/oauth/client.json";
  const document = (over: Record<string, unknown> = {}) => ({
    client_id: APP_URL,
    client_name: "Assistant",
    redirect_uris: [CALLBACK],
    token_endpoint_auth_method: "none",
    ...over,
  });

  it("fetches the document once, then completes the flow without registration", async () => {
    await api.close();
    let fetched = 0;
    api = await createTestApi({
      clientDocuments: async (url) => {
        fetched++;
        expect(url).toBe(APP_URL);
        return document();
      },
    });
    const cookie = await signedIn(api);
    const { verifier, challenge } = pkce();
    const params = authorizeParams({ client_id: APP_URL }, challenge);

    const shown = (await (await review(params, cookie)).json()) as Record<string, unknown>;
    expect(shown).toMatchObject({ status: "ready", app: { name: "Assistant", identified_by: "metadata document" } });

    const code = await approve(api, cookie, params);
    expect(fetched).toBe(1); // the copy is reused within the hour
    const res = await form(api, "/api/oauth/token", {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: APP_URL,
    });
    expect(res.status).toBe(200);
    expect((await listTools(((await res.json()) as Tokens).access_token)).status).toBe(200);
  });

  it("refuses a document that names another client id, or lists an unsafe return address", async () => {
    for (const bad of [
      document({ client_id: "https://someone-else.example/client.json" }),
      document({ redirect_uris: ["javascript:alert(1)"] }),
      "nonsense",
    ]) {
      await api.close();
      api = await createTestApi({ clientDocuments: async () => bad });
      const body = (await (await review(authorizeParams({ client_id: APP_URL }, pkce().challenge))).json()) as Record<
        string,
        unknown
      >;
      expect(body).toMatchObject({ status: "error", error: "invalid_client", redirect_to: null });
    }
  });

  it("never asks for a document from an address inside a network", async () => {
    await api.close();
    let fetched = 0;
    api = await createTestApi({
      clientDocuments: async () => {
        fetched++;
        return document();
      },
    });
    for (const id of [
      "http://assistant.example/client.json",
      "https://localhost/client.json",
      "https://127.0.0.1/client.json",
      "https://[::1]/client.json",
      "https://intranet/client.json",
      "https://service.internal/client.json",
      "https://assistant.example/",
      "https://user:pw@assistant.example/client.json",
    ]) {
      const body = (await (await review(authorizeParams({ client_id: id }, pkce().challenge))).json()) as Record<
        string,
        unknown
      >;
      expect(body, id).toMatchObject({ status: "error", error: "invalid_client" });
    }
    expect(fetched).toBe(0);
  });

  it("tells public addresses from private ones", () => {
    for (const ip of [
      "10.0.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.5.4",
      "192.168.1.1",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:10.0.0.1",
      "not-an-ip",
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
    expect(isClientDocumentUrl(APP_URL)).toBe(true);
  });

  it("the real fetcher refuses a name that resolves to a private address, a redirect, and an oversized body", async () => {
    const ok = async () => [{ address: "93.184.216.34" }];
    const reply = (body: string, init: ResponseInit = {}) =>
      (async () => new Response(body, init)) as unknown as typeof fetch;

    await expect(fetchClientDocument(APP_URL, async () => [{ address: "10.0.0.7" }], reply("{}"))).rejects.toThrow(
      /public address/,
    );
    await expect(
      fetchClientDocument(APP_URL, async () => [{ address: "93.184.216.34" }, { address: "127.0.0.1" }], reply("{}")),
    ).rejects.toThrow(/public address/);
    await expect(fetchClientDocument(APP_URL, ok, reply("", { status: 404 }))).rejects.toThrow(/404/);
    await expect(fetchClientDocument(APP_URL, ok, reply("x".repeat(70_000)))).rejects.toThrow(/too large/);
    await expect(fetchClientDocument("https://10.0.0.1/c.json", ok, reply("{}"))).rejects.toThrow(
      /not a client metadata URL/,
    );

    let seen: RequestInit | undefined;
    const spy = (async (_url: string, init: RequestInit) => {
      seen = init;
      return new Response(JSON.stringify(document()));
    }) as unknown as typeof fetch;
    expect(await fetchClientDocument(APP_URL, ok, spy)).toMatchObject({ client_id: APP_URL });
    expect(seen?.redirect).toBe("error");
  });
});
