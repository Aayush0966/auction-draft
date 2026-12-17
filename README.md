# Auction Draft

Real-time multiplayer party game. Runs **directly on Vercel** (serverless + polling), and locally with a plain Node server.

## Deploy to Vercel (the normal way)

1. Import this repo in Vercel — no build settings to change (`vercel.json` configures cache headers; the client bundle `public/app.js` is committed ready-built, and the API is plain serverless functions in `api/`).
2. Configure the existing Vercel project to use the **same Upstash Redis database as the other party games**. Set the server-only pair `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, or the Vercel fallback pair `KV_REST_API_URL` and `KV_REST_API_TOKEN` (see `.env.example`). Do not provision an extra database for this game.
3. Deploy. Done.

How it works on Vercel: there is no long-lived server. Rooms are JSON in Redis (`lib/store.js`), the game engine is `lib/game.js`, and every timed behaviour from the old WebSocket server (sold-lot delay, reconnect grace) is a lazy deadline checked on each request (`step()` in `lib/game.js`). Clients poll `GET /api/game?code&pid` every two seconds during active play, or every four seconds in the lobby and on score screens. The poll also updates presence. Hidden tabs pause; the final screen polls slowly so guests can see the host start a rematch. With no Redis env the store falls back to in-memory, which is **local-only**.

Rooms use `ad:room:<code>` and expire six hours after creation or the last write. Redis writes use a short per-room lease and only the current lease-holder can commit. Redis is never called from the browser.

The shared Upstash Free database has a [500,000-command monthly quota, 250 MB storage and 10 GB monthly bandwidth](https://upstash.com/pricing/redis). It's [archived after at least 30 days of inactivity](https://upstash.com/docs/redis/help/faq); one request every few weeks keeps it active.

Optional environment variables for the AI judge: `GROQ_API_KEY`, `GEMINI_API_KEY`, `CEREBRAS_API_KEY` or `OPENROUTER_API_KEY`, with optional `AI_PROVIDER` and `GROQ_MODEL`, `GEMINI_MODEL`, `CEREBRAS_MODEL` or `OPENROUTER_MODEL` overrides. If absent, or if `AI_JUDGE_DISABLE=1`, the existing built-in judge is used. `PORT` only controls the local Node server.

## Run locally

```
npm install
npm start          # node server.js — serves the game + API at http://localhost:3000
npm test           # end-to-end HTTP test against a scratch server
npm run test:redis # same game flow plus lock/TTL checks on disposable Redis (requires redis-server and redis-cli)
npm run check      # type-check the TypeScript sources
npm run build      # rebuild public/app.js from client/ (commit the result)
```

During the auction, press `B` to bid and `P` to pass. On phones the lobby has a Share button for the invite link.

Open the URL on each phone or browser. One player creates a room, the others join with the 4-letter code.
`PORT=8080 npm start` changes the port.

The original TypeScript/WebSocket server is kept untouched as a legacy local alternative: `npm run start:legacy`.

## Where things live

- `lib/game.js`      all game rules and room state (the serverless port of `server/index.ts`; server is the single source of truth)
- `lib/handler.js`   request routing for create/join/rejoin/act/leave + room views
- `lib/store.js`     Upstash Redis REST store, in-memory fallback locally
- `lib/data.js`      themes and lot lists (JS port of `shared/themes.ts` + `shared/collections.ts`)
- `api/game.js`      the single game endpoint (GET poll + POST actions)
- `api/room.js`      room-info lookup for invite links
- `server.js`        local dev server: serves `public/` and mounts the same handler
- `shared/types.ts`  the `View` object sent to every client
- `shared/themes.ts` themes and item lists (34+ items per theme; add your own — mirror them in `lib/data.js`)
- `client/main.ts`   every screen; only the transport changed (polling + fetch instead of WebSocket)
- `public/styles.css` all styling and colour tokens (`:root`)
- `server/index.ts`  legacy WebSocket server, kept for local use

## Images

The 80 photos from `auction-draft-images.zip` are served locally as optimized WebP files in `public/images/`. The collection entries in `shared/collections.ts` connect each photo to the gallery and the Mixed collection game theme. Original themes reuse matching photos and use text-only entries for items without a matching photo. The ZIP includes the original image source manifest.

### New categories and generated lot art

`Animal kingdom`, `Sports day`, `Survival kit` and `Party planner` (36 lots each) use
[Microsoft Fluent Emoji](https://github.com/microsoft/fluentui-emoji) 3D renders (MIT licence),
composited onto a soft per-category backdrop. The same treatment fills generic lots that had no photo
in Food menu, Dream house, Powers and Doraemon Gadgets. Lots that still have no photo (mostly licensed
characters) are shown as a monogram card (`lotArt()` in `client/presentation.ts`) instead of an empty box.

After adding images to a folder, run `npm run build`: it re-syncs `lib/image-manifest.json` and rebuilds `public/app.js`.

### Fonts

`public/fonts/` holds self-hosted Instrument Serif (display) and Inter (UI), both under the SIL Open Font Licence
(licence files alongside).

## Rules implemented

$20 and 4 slots per player, 3 to 8 players, bidding opens at $1 in turn order (bid or pass, pass = out for that lot),
you cannot bid more than your money minus $1 per other empty slot, full lineups sit out, leftovers fill empty slots free,
secret vote (no self-vote), 3 points for most votes (ties share), 1 for second, multi-round leaderboard.
Football players: 14 picks (XI + 3 bench) and $120. The auction runs in three rounds, in this order:
Legends, Superstars, then Squad players (lists in `footballStages` in `shared/catalog.json`).
Each round opens with a 10-second look at its pool (the host can start bidding early), and the pool panel
shows every round's players as sold, yours, on the block or still to come. Managers can switch between
8 formations any time until the votes are counted; players are re-seated in their best positions.
Edge cases: disconnected players auto-pass once their reconnect grace runs out and can rejoin (same browser tab), host can skip a turn,
host passes to the next player if the host leaves, lots nobody bids on go to the leftover pile.
