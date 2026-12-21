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
| Auth and profile | next |
| Commerce API | planned |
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

## What is in place

- `src/domain`: pure, fully tested rules. Diet and allergen checks, delivery ETA (prep time plus distance-based travel), opening hours, and a sanitiser that quarantines prompt injections found in restaurant descriptions.
- `src/db`: Postgres schema (Drizzle), migrations, and an idempotent, validated seed from `data/`.
- `tests`: Vitest suite running against real in-memory Postgres.
