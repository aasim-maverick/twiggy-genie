import type { ResolvedModel } from "@/agent/model";
import type { Db } from "@/db/client";
import type { AuthContext } from "@/services/auth";
import type { WeatherProvider } from "@/services/suggestions";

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
  };
};
