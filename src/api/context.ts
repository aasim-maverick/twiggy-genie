import type { ResolvedModel } from "@/agent/model";
import type { Db } from "@/db/client";
import type { AuthContext } from "@/services/auth";
import type { WeatherProvider } from "@/services/suggestions";
import type { ClientDocumentFetcher } from "@/services/security/client-document";
import type { Transcriber } from "@/services/transcribe";

/** What the API needs from the outside world. Tests pass an in-memory database and a fixed clock. */
export interface ApiDeps {
  db: () => Promise<Db>;
  now?: () => Date;
  /** Tests inject a scripted language model for Genie here. Production resolves it from the environment. */
  genieModel?: () => ResolvedModel;
  /** Tests replace the wait inside streaming endpoints, so a five-minute delivery plays out in milliseconds. */
  sleep?: (ms: number) => Promise<unknown>;
  /** Tests inject the weather. Production asks Open-Meteo (see src/services/suggestions.ts). */
  weather?: WeatherProvider;
  /** Tests inject the speech-to-text function. Production asks the language model. */
  transcriber?: Transcriber;
  /** Tests inject how an OAuth client's metadata document is fetched. Production fetches it, fenced in. */
  clientDocuments?: ClientDocumentFetcher;
}

export type ApiEnv = {
  Variables: {
    db: Db;
    now: Date;
    /** Set by `requireAuth`. Only read it in routes behind that middleware. */
    auth: AuthContext;
    genieModel?: ResolvedModel;
    /** A live clock (unlike `now`, which is frozen for the request). For things that measure elapsed time. */
    clock: () => Date;
    sleep: (ms: number) => Promise<unknown>;
    weather: WeatherProvider;
    transcriber: Transcriber | undefined;
    clientDocuments: ClientDocumentFetcher;
  };
};
