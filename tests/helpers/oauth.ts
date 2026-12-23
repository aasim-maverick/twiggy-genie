import { createHash, randomBytes } from "node:crypto";
import { handleWellKnown } from "@/api/well-known";
import { sessionCookieFrom, validSignup, type TestApi } from "./api";
import { mcpFetch } from "./mcp";

export const SITE = "http://twiggy.test";
export const CALLBACK = "https://assistant.example/oauth/callback";

/** The whole site as one fetch function: discovery documents, the API and /mcp, routed as Next.js routes them. */
export const siteFetch =
  (api: TestApi) =>
  async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (path.startsWith("/.well-known/")) return handleWellKnown(request);
    if (path === "/mcp") return mcpFetch(api)(request);
    return api.fetch(request);
  };

/** A PKCE pair: the secret an app keeps, and the hash of it that it sends first. */
export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export const form = (
  api: TestApi,
  path: string,
  fields: Record<string, string>,
  headers: Record<string, string> = {},
) =>
  api.call("POST", path, {
    body: new URLSearchParams(fields).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
  });

/** Signs a person up and returns their session cookie. */
export async function signedIn(api: TestApi, email = "asha@example.com"): Promise<string> {
  const res = await api.call("POST", "/api/auth/signup", { json: validSignup({ email }) });
  if (res.status !== 201) throw new Error(`signup failed: ${await res.text()}`);
  return sessionCookieFrom(res);
}

export interface TestClient {
  client_id: string;
  client_secret?: string;
  redirect_uris: string[];
}

export async function registerApp(api: TestApi, over: Record<string, unknown> = {}): Promise<TestClient> {
  const res = await api.call("POST", "/api/oauth/register", {
    json: { client_name: "Test assistant", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none", ...over },
  });
  if (res.status !== 201) throw new Error(`registration failed: ${await res.text()}`);
  return (await res.json()) as TestClient;
}

export const authorizeParams = (
  client: { client_id: string },
  challenge: string,
  over: Record<string, string> = {},
) => ({
  response_type: "code",
  client_id: client.client_id,
  redirect_uri: CALLBACK,
  code_challenge: challenge,
  code_challenge_method: "S256",
  state: "state-123",
  resource: `${SITE}/mcp`,
  ...over,
});

/** The user clicks Allow: returns the code that lands on the app's redirect address. */
export async function approve(api: TestApi, cookie: string, request: Record<string, string>): Promise<string> {
  const res = await api.call("POST", "/api/oauth/authorize/decision", { cookie, json: { approve: true, request } });
  if (res.status !== 200) throw new Error(`approval failed: ${await res.text()}`);
  const { redirect_to } = (await res.json()) as { redirect_to: string };
  const code = new URL(redirect_to).searchParams.get("code");
  if (!code) throw new Error(`no code in ${redirect_to}`);
  return code;
}

export interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
  scope: string;
}

/** Register, approve, exchange: everything an app does to end up holding tokens. */
export async function connectApp(api: TestApi, cookie: string, over: Record<string, unknown> = {}) {
  const client = await registerApp(api, over);
  const { verifier, challenge } = pkce();
  const code = await approve(api, cookie, authorizeParams(client, challenge));
  const res = await form(api, "/api/oauth/token", {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    client_id: client.client_id,
    redirect_uri: CALLBACK,
    ...(client.client_secret ? { client_secret: client.client_secret } : {}),
  });
  if (res.status !== 200) throw new Error(`token exchange failed: ${await res.text()}`);
  return { client, tokens: (await res.json()) as Tokens };
}
