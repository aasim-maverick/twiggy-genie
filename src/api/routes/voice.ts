import { OpenAPIHono, z } from "@hono/zod-openapi";
import { enforceRateLimit, RATE_LIMITS } from "@/services/rate-limit";
import { MAX_AUDIO_BYTES, transcribe, type SpeechLang } from "@/services/transcribe";
import { AppError } from "@/services/errors";
import type { ApiEnv } from "../context";
import { requireAuth } from "../http";
import { errorJson } from "../schemas";

/**
 * POST /api/voice/transcribe: speech to text for browsers without their own
 * speech recognition. See src/services/transcribe.ts for why it exists.
 */

export const voiceRoutes = new OpenAPIHono<ApiEnv>();
voiceRoutes.use("/voice/*", requireAuth());

voiceRoutes.openAPIRegistry.registerPath({
  method: "post",
  path: "/voice/transcribe",
  tags: ["Genie"],
  summary: "Transcribe a short voice recording",
  description:
    "For browsers that have no speech recognition of their own (Firefox, Brave). Send a PCM WAV file of at most 30 seconds as the request " +
    "body with Content-Type audio/wav. Returns the words spoken, as text. The audio is transcribed by Genie's language model and is not stored. " +
    "The text is not acted on: the client puts it in the message box and sends it to /api/chat like anything typed.",
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  request: {
    query: z.object({
      lang: z.enum(["en-IN", "hi-IN"]).optional().openapi({ description: "The language spoken. Default en-IN." }),
    }),
    body: { required: true, content: { "audio/wav": { schema: z.string().openapi({ format: "binary" }) } } },
  },
  responses: {
    200: {
      description: "The transcript. `text` is empty when nothing intelligible was said.",
      content: {
        "application/json": {
          schema: z.object({ text: z.string(), lang: z.enum(["en-IN", "hi-IN"]), seconds: z.number() }),
        },
      },
    },
    400: errorJson("Not a WAV recording."),
    401: errorJson("Not signed in."),
    413: errorJson("The recording is too long."),
    429: errorJson("Too many recordings."),
    503: errorJson("The model is not configured, or could not transcribe just now."),
  },
});

voiceRoutes.post("/voice/transcribe", async (c) => {
  const user = c.get("auth").user;
  await enforceRateLimit(c.get("db"), `voice:user:${user.id}`, RATE_LIMITS.voicePerUser, c.get("now"));

  // Refuse an oversized upload from its declared length, before reading it.
  const declared = Number(c.req.header("content-length") ?? 0);
  if (declared > MAX_AUDIO_BYTES) throw new AppError("AUDIO_TOO_LARGE", 413, "A recording can be at most 30 seconds.");
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  const lang: SpeechLang = c.req.query("lang") === "hi-IN" ? "hi-IN" : "en-IN";
  return c.json(await transcribe(bytes, lang, c.get("transcriber")), 200);
});
