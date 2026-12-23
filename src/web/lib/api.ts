import type { AuthorizationReview } from "./connect";
import type {
  ConnectionView,
  GroupInviteView,
  GroupPreviewView,
  GroupSummaryView,
  GroupView,
  MenuView,
  NoteView,
  PreferencesView,
  ReorderView,
  SuggestionsView,
  TrackingView,
  CartView,
  ConversationSummary,
  GenieMessage,
  MetaOptions,
  OrderView,
  PreviewView,
  PublicToken,
  PublicUser,
} from "./types";

/**
 * The browser's client for the Twiggy Commerce API.
 *
 * The web app has no private backend: every screen talks to the same public
 * REST API that is documented at /api/docs, with the session cookie the login
 * endpoint set. If the app can do it, so can anyone with the docs.
 */

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

interface ErrorBody {
  error?: { code?: string; message?: string; details?: Record<string, unknown> };
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new ApiError("NETWORK", 0, "Could not reach Twiggy. Check your connection and try again.");
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as (T & ErrorBody) | null;
  if (!res.ok) {
    const e = data?.error;
    throw new ApiError(
      e?.code ?? "HTTP_ERROR",
      res.status,
      e?.message ?? `Request failed (${res.status}).`,
      e?.details ?? {},
    );
  }
  return data as T;
}

export interface ProfileInput {
  name?: string;
  diet?: string;
  allergens?: string[];
  default_budget?: number | null;
  address?: { line?: string | null; area?: string | null; city?: string | null } | null;
}

export interface CartChange {
  message: string;
  cart: CartView;
}

export const api = {
  /* identity */
  me: () => request<{ user: PublicUser }>("GET", "/api/me").then((r) => r.user),
  signup: (input: ProfileInput & { email: string; password: string }) =>
    request<{ user: PublicUser }>("POST", "/api/auth/signup", input).then((r) => r.user),
  login: (email: string, password: string) =>
    request<{ user: PublicUser }>("POST", "/api/auth/login", { email, password }).then((r) => r.user),
  guest: (input: ProfileInput) => request<{ user: PublicUser }>("POST", "/api/auth/guest", input).then((r) => r.user),
  logout: () => request<void>("POST", "/api/auth/logout"),
  updateProfile: (input: ProfileInput) => request<{ user: PublicUser }>("PATCH", "/api/me", input).then((r) => r.user),
  options: () => request<MetaOptions>("GET", "/api/meta/options"),

  /* access tokens for MCP clients */
  tokens: () => request<{ tokens: PublicToken[] }>("GET", "/api/me/tokens").then((r) => r.tokens),
  createToken: (name: string) =>
    request<{ token: string; details: PublicToken }>("POST", "/api/me/tokens", name ? { name } : {}),
  revokeToken: (id: string) => request<void>("DELETE", `/api/me/tokens/${encodeURIComponent(id)}`),

  /* assistants connected with OAuth */
  reviewAuthorization: (params: Record<string, string>) =>
    request<AuthorizationReview>("GET", `/api/oauth/authorize/request?${new URLSearchParams(params)}`),
  decideAuthorization: (approve: boolean, params: Record<string, string>) =>
    request<{ redirect_to: string }>("POST", "/api/oauth/authorize/decision", { approve, request: params }),
  connections: () => request<{ connections: ConnectionView[]; mcp_url: string }>("GET", "/api/me/connections"),
  disconnect: (id: string) => request<void>("DELETE", `/api/me/connections/${encodeURIComponent(id)}`),

  /* cart */
  cart: () => request<CartView>("GET", "/api/cart"),
  addToCart: (dishId: string, quantity = 1, replaceCart = false) =>
    request<CartChange>("POST", "/api/cart/items", { dish_id: dishId, quantity, replace_cart: replaceCart }),
  setQuantity: (dishId: string, quantity: number) =>
    request<CartChange>("PATCH", `/api/cart/items/${encodeURIComponent(dishId)}`, { quantity }),
  clearCart: () => request<CartChange>("DELETE", "/api/cart"),

  /* orders */
  preview: () => request<PreviewView>("POST", "/api/orders/preview", {}),
  placeOrder: (confirmationId: string, reconfirmationCode?: string | null) =>
    request<OrderView>("POST", "/api/orders", {
      confirmation_id: confirmationId,
      reconfirmation_code: reconfirmationCode ?? null,
    }),
  orders: (limit = 10) => request<{ orders: OrderView[] }>("GET", `/api/orders?limit=${limit}`).then((r) => r.orders),
  order: (id: string) => request<OrderView>("GET", `/api/orders/${encodeURIComponent(id)}`),
  cancelOrder: (id: string) => request<OrderView>("POST", `/api/orders/${encodeURIComponent(id)}/cancel`, {}),

  tracking: (id: string) => request<TrackingView>("GET", `/api/orders/${encodeURIComponent(id)}/tracking`),
  /** The live event stream for an order. An EventSource sends the session cookie by itself. */
  orderEventsUrl: (id: string) => `/api/orders/${encodeURIComponent(id)}/events`,

  /* memory */
  preferences: () => request<PreferencesView>("GET", "/api/me/preferences"),
  rememberNote: (text: string, kind: NoteView["kind"] = "note") =>
    request<{ message: string; note: NoteView }>("POST", "/api/me/preferences/notes", { text, kind }).then(
      (r) => r.note,
    ),
  forgetNote: (id: string) => request<void>("DELETE", `/api/me/preferences/notes/${encodeURIComponent(id)}`),
  reorder: (input: { order_id?: string; restaurant?: string } = {}) =>
    request<ReorderView>("POST", "/api/cart/reorder", input),

  suggestions: () => request<SuggestionsView>("GET", "/api/suggestions"),

  /** Speech to text on the server, for browsers with no recognition of their own. The body is a WAV file. */
  transcribe: async (wav: Uint8Array, lang: "en-IN" | "hi-IN"): Promise<{ text: string; seconds: number }> => {
    let res: Response;
    try {
      res = await fetch(`/api/voice/transcribe?lang=${lang}`, {
        method: "POST",
        headers: { "content-type": "audio/wav" },
        body: wav as BodyInit,
        credentials: "same-origin",
        cache: "no-store",
      });
    } catch {
      throw new ApiError("NETWORK", 0, "Could not reach Twiggy. Check your connection and try again.");
    }
    const data = (await res.json().catch(() => null)) as {
      text?: string;
      seconds?: number;
      error?: ErrorBody["error"];
    } | null;
    if (!res.ok) {
      throw new ApiError(
        data?.error?.code ?? "HTTP_ERROR",
        res.status,
        data?.error?.message ?? "Could not transcribe that.",
      );
    }
    return { text: data?.text ?? "", seconds: data?.seconds ?? 0 };
  },

  /* group orders */
  menu: (restaurantId: string) => request<MenuView>("GET", `/api/restaurants/${encodeURIComponent(restaurantId)}/menu`),
  groups: () => request<{ groups: GroupSummaryView[] }>("GET", "/api/groups").then((r) => r.groups),
  createGroup: (input: { restaurant_id?: string; from_cart?: boolean } = {}) =>
    request<GroupView>("POST", "/api/groups", input),
  groupInvite: (code: string) => request<GroupInviteView>("GET", `/api/groups/${encodeURIComponent(code)}/invite`),
  joinGroup: (code: string) => request<GroupView>("POST", `/api/groups/${encodeURIComponent(code)}/join`, {}),
  group: (code: string) => request<GroupView>("GET", `/api/groups/${encodeURIComponent(code)}`),
  addGroupItem: (code: string, dishId: string, quantity = 1) =>
    request<GroupView>("POST", `/api/groups/${encodeURIComponent(code)}/items`, { dish_id: dishId, quantity }),
  setGroupItem: (code: string, dishId: string, quantity: number, memberId?: string) =>
    request<GroupView>("PATCH", `/api/groups/${encodeURIComponent(code)}/items/${encodeURIComponent(dishId)}`, {
      quantity,
      ...(memberId ? { member_id: memberId } : {}),
    }),
  previewGroup: (code: string) =>
    request<GroupPreviewView>("POST", `/api/groups/${encodeURIComponent(code)}/preview`, {}),
  placeGroup: (code: string, confirmationId: string, reconfirmationCode?: string | null) =>
    request<{ order: OrderView; group: GroupView }>("POST", `/api/groups/${encodeURIComponent(code)}/order`, {
      confirmation_id: confirmationId,
      reconfirmation_code: reconfirmationCode ?? null,
    }),
  closeGroup: (code: string) => request<GroupView>("POST", `/api/groups/${encodeURIComponent(code)}/close`, {}),
  groupEventsUrl: (code: string) => `/api/groups/${encodeURIComponent(code)}/events`,

  /* conversations with Genie */
  chats: () => request<{ chats: ConversationSummary[] }>("GET", "/api/chats").then((r) => r.chats),
  chat: (id: string) =>
    request<ConversationSummary & { messages: GenieMessage[] }>("GET", `/api/chats/${encodeURIComponent(id)}`),
  deleteChat: (id: string) => request<void>("DELETE", `/api/chats/${encodeURIComponent(id)}`),
};

/** A message a person can read, whatever was thrown. */
export const messageOf = (err: unknown): string =>
  err instanceof ApiError || err instanceof Error ? err.message : "Something went wrong.";
