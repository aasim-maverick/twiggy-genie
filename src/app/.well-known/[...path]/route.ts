import { handleWellKnown } from "@/api/well-known";

/**
 * OAuth discovery documents: /.well-known/oauth-protected-resource and
 * /.well-known/oauth-authorization-server. See src/api/well-known.ts.
 */
const handle = (request: Request) => handleWellKnown(request);

export { handle as GET, handle as OPTIONS };
