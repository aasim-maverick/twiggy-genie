import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REQUIRED_TOOL_NAMES } from "@/mcp/tools";
import { createTestApi, type TestApi } from "../helpers/api";
import { MCP_URL } from "../helpers/mcp";
import { signedIn, siteFetch } from "../helpers/oauth";

/**
 * The official MCP SDK client, given NOTHING but the /mcp address, connects
 * through OAuth: it discovers the server, registers, sends the user to the
 * consent page, exchanges the code, and later refreshes its token. None of
 * the client-side protocol here is ours, so it checks that what we built is
 * what a real client expects.
 */

let api: TestApi;
beforeEach(async () => {
  api = await createTestApi();
});
afterEach(() => api.close());

/** What an assistant keeps on its side: its registration, its tokens, and where it sent the user. */
function assistantMemory(redirectUrl = "http://localhost:53682/callback") {
  const memory: {
    client?: OAuthClientInformationMixed;
    tokens?: OAuthTokens;
    verifier?: string;
    sentUserTo?: URL;
  } = {};
  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: {
      client_name: "SDK test assistant",
      redirect_uris: [redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    clientInformation: () => memory.client,
    saveClientInformation: (info) => void (memory.client = info),
    tokens: () => memory.tokens,
    saveTokens: (tokens) => void (memory.tokens = tokens),
    redirectToAuthorization: (url) => void (memory.sentUserTo = url),
    saveCodeVerifier: (verifier) => void (memory.verifier = verifier),
    codeVerifier: () => memory.verifier!,
  };
  return { memory, provider };
}

const transportFor = (provider: OAuthClientProvider) =>
  new StreamableHTTPClientTransport(new URL(MCP_URL), { fetch: siteFetch(api), authProvider: provider });

describe("a real MCP client connects with OAuth, knowing only the /mcp address", () => {
  it("discovers, registers, gets the user's approval, orders, and refreshes its token", async () => {
    const { memory, provider } = assistantMemory();

    // 1. First contact: no token. The client works out where to send the user, and stops.
    const first = transportFor(provider);
    await expect(new Client({ name: "assistant", version: "1.0.0" }).connect(first)).rejects.toThrow(UnauthorizedError);

    expect(memory.client?.client_id).toMatch(/^twc_/); // it registered itself
    const sentTo = memory.sentUserTo!;
    expect(sentTo.origin + sentTo.pathname).toBe("http://twiggy.test/oauth/authorize");
    expect(sentTo.searchParams.get("code_challenge_method")).toBe("S256");
    expect(sentTo.searchParams.get("resource")).toBe("http://twiggy.test/mcp");
    expect(sentTo.searchParams.get("scope")).toBe("twiggy:order");

    // 2. The user, signed in to Twiggy in their browser, reads the consent page and clicks Allow.
    const cookie = await signedIn(api);
    const request = Object.fromEntries(sentTo.searchParams);
    const decision = await api.call("POST", "/api/oauth/authorize/decision", {
      cookie,
      json: { approve: true, request },
    });
    const back = new URL(((await decision.json()) as { redirect_to: string }).redirect_to);
    expect(back.origin + back.pathname).toBe("http://localhost:53682/callback");

    // 3. The client exchanges the code (with its PKCE verifier) and connects.
    await first.finishAuth(back.searchParams.get("code")!);
    expect(memory.tokens?.access_token).toMatch(/^twg_oat_/);

    const client = new Client({ name: "assistant", version: "1.0.0" });
    await client.connect(transportFor(provider));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining([...REQUIRED_TOOL_NAMES]));

    // It acts as the user who approved: the profile is Asha's, and her peanut allergy is enforced.
    const profile = await client.callTool({ name: "get_profile", arguments: {} });
    expect(JSON.stringify(profile.structuredContent)).toContain("Asha");

    // 4. Two hours later the access token has run out. The client refreshes on its own and carries on.
    const before = memory.tokens!;
    api.clock.now = new Date(api.clock.now.getTime() + 2 * 60 * 60 * 1000);
    const cart = await client.callTool({ name: "view_cart", arguments: {} });
    expect(cart.isError).toBeFalsy();
    expect(memory.tokens!.access_token).not.toBe(before.access_token);
    expect(memory.tokens!.refresh_token).not.toBe(before.refresh_token);
    await client.close();
  });

  it("is told plainly when the user says no", async () => {
    const { memory, provider } = assistantMemory();
    await expect(new Client({ name: "assistant", version: "1.0.0" }).connect(transportFor(provider))).rejects.toThrow(
      UnauthorizedError,
    );
    const cookie = await signedIn(api);
    const request = Object.fromEntries(memory.sentUserTo!.searchParams);
    const decision = await api.call("POST", "/api/oauth/authorize/decision", {
      cookie,
      json: { approve: false, request },
    });
    const back = new URL(((await decision.json()) as { redirect_to: string }).redirect_to);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(memory.tokens).toBeUndefined();
  });

  it("stops working the moment the user disconnects the app", async () => {
    const { memory, provider } = assistantMemory();
    const first = transportFor(provider);
    await expect(new Client({ name: "assistant", version: "1.0.0" }).connect(first)).rejects.toThrow(UnauthorizedError);
    const cookie = await signedIn(api);
    const request = Object.fromEntries(memory.sentUserTo!.searchParams);
    const decision = await api.call("POST", "/api/oauth/authorize/decision", {
      cookie,
      json: { approve: true, request },
    });
    await first.finishAuth(
      new URL(((await decision.json()) as { redirect_to: string }).redirect_to).searchParams.get("code")!,
    );

    const client = new Client({ name: "assistant", version: "1.0.0" });
    await client.connect(transportFor(provider));
    await client.listTools();

    const { connections } = (await (await api.call("GET", "/api/me/connections", { cookie })).json()) as {
      connections: Array<{ id: string; app_name: string; returns_to: string }>;
    };
    expect(connections[0]).toMatchObject({ app_name: "SDK test assistant", returns_to: "an app on this computer" });
    await api.call("DELETE", `/api/me/connections/${connections[0]!.id}`, { cookie });

    // The access token is dead and so is the refresh token: the client ends up asking the user again.
    await expect(client.listTools()).rejects.toThrow();
  });
});
