import { getApi } from "@/api";

/**
 * Everything under /api is handled by the Twiggy Commerce API (a Hono app).
 * This file is only the adapter: Next.js hands us a standard Request and we
 * hand back a standard Response.
 */
const handle = (request: Request) => getApi().fetch(request);

/**
 * Seconds a request may run on the host. Everything answers in well under a
 * second except two streams: a chat turn, and live order tracking, which holds
 * its connection for TRACKING_WINDOW_SECONDS (50) before the browser reconnects.
 */
export const maxDuration = 60;

export {
  handle as GET,
  handle as POST,
  handle as PUT,
  handle as PATCH,
  handle as DELETE,
  handle as OPTIONS,
  handle as HEAD,
};
