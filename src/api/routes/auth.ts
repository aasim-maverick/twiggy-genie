import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { createGuestUser, login, logout, normalizeEmail, signup } from "@/services/auth";
import { toPublicUser } from "@/services/profile";
import { enforceRateLimit, RATE_LIMITS } from "@/services/rate-limit";
import type { ApiEnv } from "../context";
import { clearSessionCookie, clientIp, sessionToken, setSessionCookie } from "../http";
import { errorJson, GuestSchema, LoginSchema, SignupSchema, UserEnvelope } from "../schemas";

const json = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });

const signupRoute = createRoute({
  method: "post",
  path: "/auth/signup",
  tags: ["Auth"],
  summary: "Create an account",
  description: "Creates the user with their profile in one step and signs them in (sets the session cookie).",
  request: { body: { content: json(SignupSchema), required: true } },
  responses: {
    201: { description: "Account created and signed in.", content: json(UserEnvelope) },
    400: errorJson("Invalid input."),
    409: errorJson("Email already registered."),
    429: errorJson("Too many attempts."),
  },
});

const guestRoute = createRoute({
  method: "post",
  path: "/auth/guest",
  tags: ["Auth"],
  summary: "Enter as a guest",
  description:
    "Creates a throwaway user with the given profile and signs the browser in, no email or password needed. " +
    "Guests are full, isolated users; they are removed after 30 days.",
  request: { body: { content: json(GuestSchema), required: true } },
  responses: {
    201: { description: "Guest created and signed in.", content: json(UserEnvelope) },
    400: errorJson("Invalid input."),
    429: errorJson("Too many attempts."),
  },
});

const loginRoute = createRoute({
  method: "post",
  path: "/auth/login",
  tags: ["Auth"],
  summary: "Log in",
  request: { body: { content: json(LoginSchema), required: true } },
  responses: {
    200: { description: "Signed in (sets the session cookie).", content: json(UserEnvelope) },
    401: errorJson("Incorrect email or password."),
    429: errorJson("Too many attempts."),
  },
});

const logoutRoute = createRoute({
  method: "post",
  path: "/auth/logout",
  tags: ["Auth"],
  summary: "Log out",
  description: "Revokes the current session on the server and clears the cookie.",
  responses: { 204: { description: "Signed out." } },
});

export const authRoutes = new OpenAPIHono<ApiEnv>();

authRoutes.openapi(signupRoute, async (c) => {
  const db = c.get("db");
  const now = c.get("now");
  await enforceRateLimit(db, `signup:ip:${clientIp(c)}`, RATE_LIMITS.signupPerIp, now);

  const { user, session } = await signup(db, c.req.valid("json"), now);
  setSessionCookie(c, session.token);
  return c.json({ user: toPublicUser(user) }, 201);
});

authRoutes.openapi(guestRoute, async (c) => {
  const db = c.get("db");
  const now = c.get("now");
  await enforceRateLimit(db, `guest:ip:${clientIp(c)}`, RATE_LIMITS.guestPerIp, now);

  const { user, session } = await createGuestUser(db, c.req.valid("json"), now);
  setSessionCookie(c, session.token);
  return c.json({ user: toPublicUser(user) }, 201);
});

authRoutes.openapi(loginRoute, async (c) => {
  const db = c.get("db");
  const now = c.get("now");
  const body = c.req.valid("json");
  await enforceRateLimit(db, `login:ip:${clientIp(c)}`, RATE_LIMITS.loginPerIp, now);
  await enforceRateLimit(db, `login:email:${normalizeEmail(body.email)}`, RATE_LIMITS.loginPerEmail, now);

  const { user, session } = await login(db, body, now);
  setSessionCookie(c, session.token);
  return c.json({ user: toPublicUser(user) }, 200);
});

authRoutes.openapi(logoutRoute, async (c) => {
  const token = sessionToken(c);
  if (token) await logout(c.get("db"), token, c.get("now"));
  clearSessionCookie(c);
  return c.body(null, 204);
});
