/**
 * A real MCP client that connects to Twiggy with OAuth, from a terminal.
 *
 *   pnpm oauth:connect                               # http://localhost:3000/mcp
 *   pnpm oauth:connect https://your-site.example/mcp
 *
 * It is given nothing but the /mcp address. Everything else is the official
 * MCP SDK's own client code: it discovers the authorization server, registers
 * itself, prints the address of the consent page for you to open, waits on a
 * local port for the answer, exchanges the code, and lists the tools.
 *
 * Useful as a demonstration, and as a check after a deployment that a real
 * client can get all the way through.
 */
import { createServer } from "node:http";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

const serverUrl = new URL(process.argv[2] ?? "http://localhost:3000/mcp");
const PORT = Number(process.env.OAUTH_CALLBACK_PORT ?? 53682);
const redirectUrl = `http://localhost:${PORT}/callback`;

/** Waits for the browser to come back to http://localhost:PORT/callback and returns its query. */
function waitForCallback(): Promise<URLSearchParams> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", redirectUrl);
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const ok = url.searchParams.has("code");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<body style="font-family:system-ui;background:#14101f;color:#f4efe6;display:grid;place-items:center;height:100vh">` +
          `<p>${ok ? "Connected. You can close this tab and return to the terminal." : "Not connected. See the terminal."}</p></body>`,
      );
      server.close();
      resolve(url.searchParams);
    });
    server.on("error", reject);
    server.listen(PORT, "127.0.0.1");
  });
}

async function main() {
  let client: OAuthClientInformationMixed | undefined;
  let tokens: OAuthTokens | undefined;
  let verifier = "";
  let consentPage: URL | undefined;

  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: {
      client_name: "Twiggy terminal client",
      redirect_uris: [redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    clientInformation: () => client,
    saveClientInformation: (info) => void (client = info),
    tokens: () => tokens,
    saveTokens: (t) => void (tokens = t),
    redirectToAuthorization: (url) => void (consentPage = url),
    saveCodeVerifier: (v) => void (verifier = v),
    codeVerifier: () => verifier,
  };

  console.log(`Connecting to ${serverUrl.href} with no token...`);
  const first = new StreamableHTTPClientTransport(serverUrl, { authProvider: provider });
  try {
    await new Client({ name: "twiggy-terminal", version: "1.0.0" }).connect(first);
    console.log("Connected without needing approval (a token was already held).");
  } catch (err) {
    if (!(err instanceof UnauthorizedError) || !consentPage) throw err;
    console.log(`  The server answered 401 and pointed at its discovery documents.`);
    console.log(`  Registered as client ${client?.client_id}.`);
    console.log(`\nOpen this address in your browser, sign in to Twiggy and tap Allow:\n\n  ${consentPage.href}\n`);
    console.log(`Waiting on ${redirectUrl} ...`);

    const answer = await waitForCallback();
    if (!answer.get("code")) {
      console.log(`\nNot connected: ${answer.get("error")} (${answer.get("error_description") ?? "no reason given"}).`);
      process.exit(1);
    }
    await first.finishAuth(answer.get("code")!);
    console.log(
      `  Code exchanged. Access token ends in ...${tokens?.access_token.slice(-4)}, valid ${tokens?.expires_in} s.`,
    );
  }

  const mcp = new Client({ name: "twiggy-terminal", version: "1.0.0" });
  await mcp.connect(new StreamableHTTPClientTransport(serverUrl, { authProvider: provider }));
  const { tools } = await mcp.listTools();
  console.log(`\nConnected. ${tools.length} tools: ${tools.map((t) => t.name).join(", ")}`);

  const profile = await mcp.callTool({ name: "get_profile", arguments: {} });
  const first_text = (profile.content as Array<{ text?: string }>)[0]?.text ?? "";
  console.log(`\nget_profile says: ${first_text}`);
  await mcp.close();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
