# Twiggy Genie

Order food from any AI assistant, over MCP.

Twiggy is a food delivery app in 6 Indian cities. This repository contains three pieces:

- **Twiggy Commerce API**: restaurants, menus, carts, orders and an order-status simulator.
- **Twiggy MCP server**: a remote MCP endpoint at `/mcp`, authenticated per user, so Claude, ChatGPT, Cursor or any MCP client can order food.
- **Genie**: Twiggy's own web chat agent, built on the same MCP tools.

> Work in progress. This README grows with each layer; the full guide (test token, MCP client setup, eval results, architecture) lands as those pieces ship.

## Status

| Layer | State |
|---|---|
| Foundation: domain rules, database, seed, tests | done |
| Auth and profile, test-token endpoint | done |
| Commerce API (catalogue, carts, orders) | next |
| MCP server | planned |
| Genie agent and web app | planned |
| Evals | planned |

## Run it

Requires Node 20.9 or newer and pnpm. No database to install: without a `DATABASE_URL`, the app runs on embedded Postgres (PGlite).

```bash
pnpm install
pnpm check                       # lint, typecheck, tests
PGLITE_DIR=memory pnpm db:seed   # load the dataset in memory and print the seed report
pnpm dev
```

## Get a test token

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

## API reference

With the server running, open `/api/docs` for the interactive reference, or fetch `/api/openapi.json`.

## What is in place

- `src/domain`: pure, fully tested rules. Diet and allergen checks, delivery ETA (prep time plus distance-based travel), opening hours, and a sanitiser that quarantines prompt injections found in restaurant descriptions.
- `src/db`: Postgres schema (Drizzle), migrations, and an idempotent, validated seed from `data/`.
- `src/services`: sign-up and login (scrypt password hashing), sessions and access tokens (stored only as hashes), profiles, and a Postgres-backed rate limiter.
- `src/api`: the Commerce API on Hono, mounted under `/api`, with OpenAPI generated from the same Zod schemas that validate requests.
- `tests`: Vitest suite running against real in-memory Postgres, 151 tests.
