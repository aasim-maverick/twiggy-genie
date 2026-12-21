import { randomBytes } from "node:crypto";

/** Prefixed random ids ("usr_Qm3...", "tok_9xK..."): unguessable, and a glance tells you what they are. */
export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString("base64url")}`;
}
