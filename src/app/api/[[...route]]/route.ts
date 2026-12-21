import { getApi } from "@/api";

/**
 * Everything under /api is handled by the Twiggy Commerce API (a Hono app).
 * This file is only the adapter: Next.js hands us a standard Request and we
 * hand back a standard Response.
 */
const handle = (request: Request) => getApi().fetch(request);

export {
  handle as GET,
  handle as POST,
  handle as PUT,
  handle as PATCH,
  handle as DELETE,
  handle as OPTIONS,
  handle as HEAD,
};
