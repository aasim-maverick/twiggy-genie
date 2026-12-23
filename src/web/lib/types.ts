/**
 * The shapes the browser works with. All of them are the server's own types,
 * imported as types only: nothing from the server ends up in the browser
 * bundle, and a change to an API response is a compile error here.
 */
export type { GenieMessage, TurnMetadata } from "@/agent/genie";
export type { PlanCode, TurnMode } from "@/agent/policy";
export type { ToolOutput } from "@/agent/tools";
export type { OrderStatus } from "@/domain/lifecycle";
export type { Allergen, Diet, VegType } from "@/domain/types";
export type { PublicToken } from "@/services/auth";
export type { CartView } from "@/services/cart";
export type { MenuView } from "@/services/catalogue";
export type { ConversationSummary } from "@/services/chat";
export type { GroupInviteView, GroupPreviewView, GroupSummaryView, GroupView } from "@/services/groups";
export type { NoteView, PreferencesView, ReorderView } from "@/services/memory";
export type { ConnectionView } from "@/services/oauth";
export type { OrderView, PreviewView } from "@/services/orders";
export type { SuggestionsView } from "@/services/suggestions";
export type { TrackingView } from "@/services/tracking";
export type { PublicUser } from "@/services/profile";
export type { SearchView } from "@/services/views";

import type { CartView } from "@/services/cart";
import type { SearchView } from "@/services/views";

export type CartItem = CartView["items"][number];
export type SearchRestaurant = SearchView["restaurants"][number];
export type DishView = SearchRestaurant["matching_dishes"][number];

export interface MetaOptions {
  diets: string[];
  allergens: string[];
  cities: Array<{ name: string; lat: number; lng: number; areas: string[] }>;
}
