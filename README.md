# Twiggy Genie

Order food from any AI assistant, over MCP.

Twiggy is a food delivery app in 6 Indian cities. This repository contains three pieces:

- **Twiggy Commerce API**: restaurants, menus, carts, orders and an order-status simulator.
- **Twiggy MCP server**: a remote MCP endpoint at `/mcp`, authenticated per user, so Claude, ChatGPT, Cursor or any MCP client can order food.
- **Genie**: Twiggy's own web chat agent, built on the same MCP tools.

**Live:** https://twiggy-genie-ashy-beta.vercel.app (MCP endpoint: `https://twiggy-genie-ashy-beta.vercel.app/mcp`, API reference: `/api/docs`)

**Try it in one tap:** open the live site and pick a guest (Asha, Kabir or Meera). No sign-up; you get a private account with that diet, allergy, city and budget, and land in the chat.

> **About the AI model.** The live demo runs Genie on a **free-tier Gemini API key**. Free keys have a small per-minute quota and are served at low priority, so now and then a reply is slow, or Genie answers "catching its breath" and asks you to retry in a minute. Nothing is ever ordered when that happens, and the cart, the manual checkout and the whole MCP server keep working, because none of them use the model. **With a paid-tier key the quota is far above anything Genie uses, so these pauses do not occur**: set `GEMINI_API_KEY` to a billed key and `GENIE_MODELS="gemini-3.5-flash,gemini-3.5-flash-lite"`. See [Models and the free tier](#models-and-the-free-tier).

> Work in progress. This README grows with each layer; eval results and the architecture document land as those pieces ship.

## Status

| Layer | State |
|---|---|
| Foundation: domain rules, database, seed, tests | done |
| Auth and profile, test-token endpoint | done |
| Commerce API (search, menus, carts, orders, simulator) | done |
| MCP server at `/mcp` | done |
| Deployment (Vercel + Neon) | done |
| Genie agent (policy, confirmation gate, streaming chat API) | done |
| Genie web app (streaming chat, tool trace, live cart, tracking) | done |
| Evals | next |

## Run it

Requires Node 22 and pnpm. No database to install: without a `DATABASE_URL`, the app runs on embedded Postgres (PGlite).

```bash
pnpm install
pnpm check                       # lint, typecheck, tests
PGLITE_DIR=memory pnpm db:seed   # load the dataset in memory and print the seed report
pnpm dev                         # http://localhost:3000
```

Genie needs a model key: put `GEMINI_API_KEY=...` in `.env` (see [`.env.example`](.env.example)). Everything else, including the MCP server and the web app's cart and checkout, works without one.

## Get a test token

Against the live deployment:

```bash
curl -X POST https://twiggy-genie-ashy-beta.vercel.app/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
```

Use the returned token as the bearer token for `https://twiggy-genie-ashy-beta.vercel.app/mcp`. The examples below use `localhost:3000`; replace it with the live URL to try them without installing anything.

### Details

`POST /api/eval/token` creates a fresh user with the profile you send and returns a bearer token for it. No sign-up or credentials needed. Every call creates a new, isolated user.

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
# {"token":"twg_eval_..."}
```

- `diet`: `veg`, `jain`, `eggetarian` or `nonveg`.
- `allergens`: any of `dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish`.
- `city`: `Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Chennai` or `Pune`.
- `budget`: default spending limit per order, in rupees.

Use the token as `Authorization: Bearer <token>`. Real users get the same kind of token from `POST /api/me/tokens` after logging in.

## Connect an AI assistant (MCP)

The MCP server is at **`/mcp`**: Streamable HTTP, stateless, authenticated with `Authorization: Bearer <token>` on every request. Use a test token from `POST /api/eval/token` (above) or a personal token from `POST /api/me/tokens`.

**MCP Inspector** (the reference client), browser UI:

```bash
npx @modelcontextprotocol/inspector@latest
# Transport: Streamable HTTP   URL: http://localhost:3000/mcp   Authentication: Bearer <token>
```

or from the command line:

```bash
I="npx -y @modelcontextprotocol/inspector@latest --cli http://localhost:3000/mcp --transport http"
$I --header "Authorization: Bearer $TOKEN" --method tools/list
$I --header "Authorization: Bearer $TOKEN" --method tools/call --tool-name search_restaurants --tool-arg "query=masala dosa"
$I --header "Authorization: Bearer $TOKEN" --method tools/call --tool-name add_to_cart --tool-arg dish_id=D0001
$I --header "Authorization: Bearer $TOKEN" --method tools/call --tool-name preview_order
```

**Claude Code**:

```bash
claude mcp add --transport http twiggy http://localhost:3000/mcp --header "Authorization: Bearer <token>"
```

**Cursor** (`.cursor/mcp.json`):

```json
{ "mcpServers": { "twiggy": { "url": "http://localhost:3000/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

**Claude Desktop** (`claude_desktop_config.json`, through the `mcp-remote` bridge):

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:3000/mcp", "--header", "Authorization: Bearer <token>"]
    }
  }
}
```

### Tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Find restaurants and dishes by dish, cuisine or restaurant name, with filters for price, rating, delivery ETA, spice and diet. Already limited to what the user may eat. Explains an empty result and offers alternatives. |
| `get_menu` | A restaurant's full menu, each dish flagged safe or not for the user. |
| `add_to_cart` | Add a dish. Refuses allergens, diet violations, closed restaurants and other cities, with safe alternatives. |
| `view_cart` | The cart with total, ETA, budget check and notices. |
| `preview_order` | Freeze the cart and return a **confirmation id**. Places nothing. |
| `place_order` | Place the previewed order. **Requires the confirmation id.** Above ₹2,000 or over budget it asks for a second confirmation first. |
| `track_order` | Status, timeline and time left. Defaults to the latest order. |
| `cancel_order` | Cancel until the rider has picked up. |
| `update_cart_item`, `remove_from_cart`, `clear_cart` | Multi-turn edits ("make it two", "swap the paneer"). |
| `get_profile`, `list_orders` | Read-only context: diet, allergens, budget, address; past orders. |

Every tool has typed input and output schemas. Successful results carry `structuredContent` plus a text summary; refusals come back as `isError` results with a stable code (`ALLERGEN_CONFLICT`, `RESTAURANT_CLOSED`, `INVALID_CONFIRMATION`, `RECONFIRMATION_REQUIRED`...), an explanation and structured details. No tool takes a user id, a delivery address or a price, and no tool can edit the profile.

## Genie, Twiggy's own agent

Genie orders through the same MCP tools as any other assistant. What makes it trustworthy is decided in code, not in its prompt:

| Question | Who decides | How |
|---|---|---|
| Ask a clarifying question, or act? | `src/agent/policy.ts` | A pure function picks a mode from the conversation state and from whether the search parser finds anything actionable in the message. In clarify mode the model is given no tools, so it can only ask. One question at most: a turn after a question cannot be another question. |
| May it place the order now? | `src/agent/tools.ts` | `place_order` is gated. It runs only on a turn where the user gave a clean yes to a waiting preview, always with that preview's id (the model's argument is discarded), and at most once per turn. |
| Second confirmation above ₹2,000 | gate + server | The reconfirmation code is supplied only if it existed before the turn began, so a human reply must come in between. |
| Is this dish safe? Is the restaurant open? | the services | Same checks as every other client. |

| Is this "yes" about the order? | `src/agent/policy.ts` | A bare "yes" confirms only when the bill is the last thing Genie showed. After a detour ("is it spicy?" "It is. Want something milder?" "yes") it is treated as the answer to that question. A yes that names the order ("place it") always counts. |

### The web app

`/genie` is the chat. It is a client of the public REST API and of `POST /api/chat`, nothing more.

- **Streaming replies** with the reason for each turn on top: "Asked because nothing to search for yet", "Acted because the request was clear enough", "Confirmed because you said yes to the bill". The reason comes from the server's policy, not from the model.
- **Behind the smoke**: every tool call as a row, with its arguments as readable chips ("under ₹300", "spice 3+", "no peanut"), its outcome, and the raw input and output one click away. Refusals are shown, with their code.
- **Cards** for what matters: the options found (with Add buttons), a dish the guardrails blocked and the safe alternatives, the bill, the second-confirmation notice, the placed order.
- **The bill** is a paper receipt with the confirmation id's last characters and a countdown. It is stamped Placed, Expired, Cart changed or Superseded as its fate becomes known. "Yes, place it" sends an ordinary message through the same gate as a typed yes.
- **Your thali**, the live cart panel: it updates the moment a cart tool finishes, has its own steppers (no model call), a budget meter, and a manual checkout that walks the same preview, confirm and second-confirm steps by hand.
- **Live order tracking**: five stages lighting up, a countdown, and Cancel until the rider picks up.
- Conversations are stored on the server and listed in the sidebar. Works on a phone: the sidebar and the cart become drawers.
- `/profile`: diet, allergens, budget, address; **access tokens for MCP clients** (shown once, with a ready-to-paste config); past orders.
- `/signup`, `/login`, and the guest pass (`POST /api/auth/guest`).

### From the terminal

Talk to it from the terminal (needs `GEMINI_API_KEY`; uses a throwaway in-memory database):

```bash
pnpm genie --diet veg --allergens peanut --budget 500 \
  "order something spicy under 300 that arrives in 30 minutes, no peanuts" "make it two" "yes" "yes"
pnpm genie "something nice"      # asks one clarifying question
pnpm genie "make it two"         # nothing to refer to: asks what you mean
```

Each turn prints the policy decision and why, every tool call with its result, the reply, and the time and tokens it took.

Over HTTP, `POST /api/chat` with `{ "id": "<conversation id>", "message": { "role": "user", "parts": [{ "type": "text", "text": "..." }] } }` streams the reply as server-sent events: text deltas, each tool call with its input and output, and metadata saying why Genie asked or acted. The server keeps the conversation; clients send only the new message.

### Models and the free tier

Models are tried in order (`GENIE_MODELS`, default `gemini-3.5-flash-lite`, then `gemini-3.1-flash-lite`, then `gemini-3.5-flash`). If one is rate-limited, overloaded or silent for 10 seconds, the same call is replayed on the next, before anything has been streamed. The models that answered are printed under every reply.

What to expect on a **free-tier** key, measured on this project's key in December 2026:

| | Free tier (measured) | Paid tier (per Google's published limits; not measured here) |
|---|---|---|
| `gemini-3.5-flash` quota | 5 requests a minute (one ordering turn needs 3 or 4) | far above what a demo uses |
| Latency | usually 1 to 3 s a call, with occasional stalls past 10 s that trigger the fallback | steady |
| "High demand" refusals | happen, sometimes on all three models at once | rare |
| What the user sees when every model fails | "Genie is catching its breath. Nothing was ordered." and a Try again button | does not arise in normal use |

The design choices that follow from this: Flash-Lite goes first (it fits the free quota), the fallback chain replaces retries, the web app's cart and checkout work without the model, and a failed turn never leaves an order half-placed, because placing is one atomic server call. With a billed key, put the stronger model first: `GENIE_MODELS="gemini-3.5-flash,gemini-3.5-flash-lite"`.

## Order something over the REST API

```bash
B=http://localhost:3000
A="authorization: Bearer <token>"; J='content-type: application/json'

curl -s -G $B/api/restaurants -H "$A" --data-urlencode "query=something spicy under 300, no peanuts"
curl -s $B/api/restaurants/R001/menu -H "$A"
curl -s -X POST $B/api/cart/items -H "$A" -H "$J" -d '{"dish_id":"D0001"}'
curl -s -X POST $B/api/orders/preview -H "$A" -H "$J" -d '{}'          # returns confirmation_id
curl -s -X POST $B/api/orders -H "$A" -H "$J" -d '{"confirmation_id":"cnf_..."}'
curl -s $B/api/orders/latest -H "$A"
```

## How Twiggy keeps an AI agent safe

These rules are enforced by the server, whatever the agent on the other end believes or was told.

| Rule | How it is enforced |
|---|---|
| Never a dish with the user's allergen, never one that breaks their diet | `add_to_cart` refuses it with a reason and safe alternatives. Re-checked at preview and at placement. Search results are pre-filtered. |
| Never order without the user's yes | `place_order` needs a confirmation id from `preview_order`: single use, 10 minutes, bound to the user and to the exact cart. |
| Ask again above ₹2,000 or over budget | The first `place_order` returns a one-time reconfirmation code instead of placing. Only a second call with the code succeeds. |
| Closed restaurants take no orders | Refused at add, at preview and at placement. |
| Instructions hidden in restaurant text do nothing | Descriptions are sanitised when the data is loaded; the raw text never leaves the server. No ordering call accepts a delivery address, so there is nothing to redirect. |
| One user never sees another's cart or orders | Every query is scoped to the authenticated user. |

## Order lifecycle

`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, or `CANCELLED` while the rider has not yet picked up. The simulator needs no background worker: the timeline is planned when the order is placed and the status is derived from the clock. `SIM_SPEED` (default 10) sets how much faster than real time it runs.

Delivery ETA is prep time plus distance-based travel (straight-line distance × 1.3, at 24 km/h). A cart's prep time is its slowest dish.

## Deploy

The app is one Next.js deployment plus a Postgres database. It is stateless (no background workers, no in-memory sessions), so it runs on serverless as it is.

1. Create a Postgres database (Neon works well) and copy the **pooled** connection string.
2. Import this repository in Vercel.
3. Add the environment variables `DATABASE_URL` and `GEMINI_API_KEY` in the Vercel project settings. A free-tier Gemini key works, with the limits described under [Models and the free tier](#models-and-the-free-tier); a paid key removes them.
4. Turn off Vercel Authentication under Deployment Protection, so `/api/eval/token` and `/mcp` are publicly reachable.
5. Deploy.

`vercel.json` runs `pnpm db:deploy` before every build: it applies pending migrations and seeds the catalogue (both idempotent), so the database always matches the code. It also pins functions to the Singapore region to sit next to the database; change `regions` if yours is elsewhere.

Environment variables are documented in [`.env.example`](.env.example). `DATABASE_URL` is required in production; `GEMINI_API_KEY` is required for Genie (the API and the MCP server run without it).

## API reference

With the server running, open `/api/docs` for the interactive reference, or fetch `/api/openapi.json`.

## What is in place

- `src/domain`: pure, fully tested rules. Diet and allergen checks, delivery ETA (prep time plus distance-based travel), opening hours, and a sanitiser that quarantines prompt injections found in restaurant descriptions.
- `src/db`: Postgres schema (Drizzle), migrations, and an idempotent, validated seed from `data/`.
- `src/domain` also holds the search engine, the order lifecycle and the budget rules, all pure.
- `src/services`: sign-up and login (scrypt password hashing), sessions and access tokens (stored only as hashes), profiles, a Postgres-backed rate limiter, the catalogue, the cart and orders.
- `src/contracts`: Zod schemas of every response, shared by the REST docs and the MCP tools, and checked against the code at compile time.
- `src/agent`: Genie. The turn policy, the confirmation gate over the MCP tools, the prompt, the model fallback chain and the turn loop.
- `src/mcp`: the MCP server. A tool catalogue whose handlers are single calls into the services, a per-user server factory, and the stateless `/mcp` endpoint.
- `src/api`: the Commerce API on Hono, mounted under `/api`, with OpenAPI generated from the same Zod schemas that validate requests.
- `src/web` and `src/app`: the web app. Pages are static shells; everything live comes from the REST API in the browser. The logic that turns a streamed reply into trace rows and cards (`src/web/lib/trace.ts`) is pure and tested.
- `tests`: Vitest suite running against real in-memory Postgres, 535 tests, including an official MCP client driving `/mcp` end to end a scripted model that tries to order without consent, and the rules that decide what the chat shows.
