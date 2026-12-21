import { getDb } from "@/db/bootstrap";
import { createApi, type Api } from "./app";

const globalForApi = globalThis as typeof globalThis & { __twiggyApi?: Api };

/** The API wired to the real database. One instance per process (survives Next.js hot reloads). */
export function getApi(): Api {
  globalForApi.__twiggyApi ??= createApi({ db: getDb });
  return globalForApi.__twiggyApi;
}
