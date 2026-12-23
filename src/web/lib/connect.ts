/**
 * Pure helpers for the consent page and the "connect an assistant" page.
 */

/** What the consent page gets back when it asks the server about an authorization request. */
export type AuthorizationReview =
  | {
      status: "ready";
      app: {
        name: string;
        returns_to: string;
        identified_by: "registration" | "metadata document";
        website: string | null;
      };
      scope: string;
      resource: string;
      account: { name: string; email: string | null; is_guest: boolean } | null;
    }
  | { status: "error"; error: string; message: string; redirect_to: string | null };

/** The OAuth parameters of an authorization request, as they arrive in the address bar. */
export const AUTHORIZE_PARAMS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "scope",
  "state",
  "resource",
] as const;

export function authorizeParamsFrom(search: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of AUTHORIZE_PARAMS) {
    const value = search.get(key);
    if (value !== null) out[key] = value;
  }
  return out;
}

/**
 * The server only ever returns redirect addresses it has checked. This is the
 * second lock on the same door: the page refuses to navigate to anything a
 * browser would run as script or open as a local document.
 */
export function isSafeRedirect(target: string): boolean {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return false;
  }
  return !["javascript:", "data:", "vbscript:", "file:", "blob:", "about:", "filesystem:", "view-source:"].includes(
    url.protocol,
  );
}

/** A redirect to an app on this computer or to an app's own scheme does not leave the page: say so afterwards. */
export function staysOnPage(target: string): boolean {
  try {
    const url = new URL(target);
    return url.protocol !== "https:" && url.protocol !== "http:";
  } catch {
    return true;
  }
}

/** What a connected assistant can do, and what no assistant can do, in the user's words. */
export const CAN_DO = [
  "Search restaurants and menus, already filtered for your diet and allergies",
  "Fill your cart and show you the bill",
  "Place an order, but only after you say yes to that exact bill",
  "Track and cancel your orders, and repeat your usual",
  "Read your diet, allergies, delivery area, budget and past orders",
] as const;

export const CANNOT_DO = [
  "Change your address, diet, allergies or budget",
  "See or change your password, or connect other apps",
  "Add a dish with your allergen, or order from a closed restaurant",
  "Place an order above ₹2,000 or over your budget without asking you a second time",
] as const;

export interface ClientGuide {
  id: string;
  name: string;
  /** Short steps, in order. */
  steps: string[];
  /** A command or a config file to copy, if the client uses one. */
  snippet?: { label: string; text: string };
}

/** How to add the server in the clients people actually use. `mcpUrl` is this site's /mcp address. */
export function clientGuides(mcpUrl: string): ClientGuide[] {
  return [
    {
      id: "claude",
      name: "Claude",
      steps: [
        "Open Settings, then Connectors, and choose to add a custom connector.",
        "Paste the address above and connect.",
        "Claude opens Twiggy in your browser: sign in and tap Allow.",
      ],
    },
    {
      id: "chatgpt",
      name: "ChatGPT",
      steps: [
        "Turn on developer mode in the connector settings and create a new connector.",
        "Paste the address above and pick OAuth as the sign-in method.",
        "Sign in to Twiggy when it asks, and tap Allow.",
      ],
    },
    {
      id: "claude-code",
      name: "Claude Code",
      steps: ["Run the command below.", "Type /mcp inside Claude Code and choose to authenticate with twiggy."],
      snippet: { label: "Terminal", text: `claude mcp add --transport http twiggy ${mcpUrl}` },
    },
    {
      id: "cursor",
      name: "Cursor",
      steps: [
        "Add this to ~/.cursor/mcp.json (or .cursor/mcp.json in a project).",
        "Cursor shows a login prompt for twiggy: follow it.",
      ],
      snippet: { label: "mcp.json", text: JSON.stringify({ mcpServers: { twiggy: { url: mcpUrl } } }, null, 2) },
    },
    {
      id: "vscode",
      name: "VS Code",
      steps: ["Add this to .vscode/mcp.json.", "Start the server from the file; VS Code asks to sign in to Twiggy."],
      snippet: {
        label: ".vscode/mcp.json",
        text: JSON.stringify({ servers: { twiggy: { type: "http", url: mcpUrl } } }, null, 2),
      },
    },
    {
      id: "inspector",
      name: "MCP Inspector",
      steps: [
        "Run the command below and open the page it prints.",
        "Choose Streamable HTTP, paste the address above, and connect: it walks through the OAuth steps one by one.",
      ],
      snippet: { label: "Terminal", text: "npx -y @modelcontextprotocol/inspector@latest" },
    },
  ];
}
