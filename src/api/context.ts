import type { Db } from "@/db/client";
import type { AuthContext } from "@/services/auth";

/** What the API needs from the outside world. Tests pass an in-memory database and a fixed clock. */
export interface ApiDeps {
  db: () => Promise<Db>;
  now?: () => Date;
}

export type ApiEnv = {
  Variables: {
    db: Db;
    now: Date;
    /** Set by `requireAuth`. Only read it in routes behind that middleware. */
    auth: AuthContext;
  };
};
