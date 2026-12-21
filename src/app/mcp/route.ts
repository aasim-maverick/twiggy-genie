import { getDb } from "@/db/bootstrap";
import { handleMcpRequest } from "@/mcp/http";

/**
 * The Twiggy MCP server lives at /mcp (Streamable HTTP, bearer token per user).
 * This file only adapts Next.js to the handler in src/mcp/http.ts.
 */
const handle = (request: Request) => handleMcpRequest(request, { db: getDb });

export { handle as GET, handle as POST, handle as DELETE, handle as OPTIONS };
