<div align="center">
  <img src="public/cover.webp" alt="Auction Draft" width="640" />

# Auction Draft

**Live:** https://auctiondraft.lowkeybuilds.dev

A live auction party game for 3 to 8 friends. Everyone gets $20 and four empty slots,<br />
bids on lots in turn, and the room votes on whose lineup wins the night.

**[Play it →](https://auction-draft-aayush-chettris-projects.vercel.app)**

</div>

## How to play

1. One player opens a room. Everyone else joins from their own phone with the 4-letter code or the invite link.
2. Pick a category: dream houses, food, Pokémon, powers, movies, villains, football players and more (16 in all, plus a mixed collection).
3. Each lot opens at $1 and goes round the table. Bid higher, or pass and sit that lot out. On a computer, `B` bids and `P` passes.
4. When every lot is sold, lineups are revealed and everyone votes in secret (no self-votes). Most votes scores 3, second place 1. An optional AI judge can add a bonus point.

**Rules in detail:** you can never bid more than your money minus $1 for each other empty slot, full lineups sit out, unsold lots fill empty slots for free, and you can sell a pick back for half price. Disconnected players auto-pass and can rejoin from the same tab; the host can skip a turn.

**Football mode:** $120 for a full squad (an XI plus 3 on the bench) bought in three rounds, Legends, Superstars and Squad players, each opening with a 10-second look at its pool. Switch between eight formations until the votes are counted.

## Tech stack

TypeScript client bundled with esbuild (no framework), Vercel serverless functions in `api/`, Upstash Redis (REST) for rooms, and optional AI judges (Groq, Gemini, Cerebras or OpenRouter).

## How it works

- **No long-lived server.** Rooms are JSON in Redis (`ad:room:<code>`, expiring 6 hours after the last write). The game rules in `lib/game.js` run on every request, and timed events such as the sold-lot pause or a reconnect grace are deadlines checked when the next request arrives.
- **Polling.** Clients poll `GET /api/game` every 2 seconds during play and every 4 seconds in the lobby, and pause when the tab is hidden.
- **Safe writes.** Each write takes a short per-room lease, so two players acting at once never overwrite each other. Redis is never called from the browser.
- **Local play.** `server.js` serves the same API and `public/` on one port. Without Redis credentials it keeps rooms in memory, which is fine locally but not on Vercel.

## Getting started

Requires Node.js 20 or newer and [pnpm](https://pnpm.io).

```bash
git clone https://github.com/Aayush0966/auction-draft.git
cd auction-draft
pnpm install
pnpm start          # builds the client, then serves the game at http://localhost:3000
```

Open the URL on several phones or browser windows. `PORT=8080 pnpm start` changes the port.

All environment variables are optional locally and listed in [`.env.example`](.env.example): `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` for shared rooms (required on Vercel), and an AI key such as `GROQ_API_KEY` for the AI judge.

### Deploy

Import the repo in Vercel and set the two Upstash variables. `vercel.json` runs `pnpm run build` and serves `public/`; the API is the plain functions in `api/`.

## Scripts

| Command | Does |
| --- | --- |
| `pnpm start` | Build the client and run the local server |
| `pnpm build` | Index the images (`lib/image-manifest.json`) and bundle `client/` into `public/app.js` |
| `pnpm test` | End-to-end HTTP test of a full game against a scratch server |
| `pnpm test:redis` | Same game plus lock and expiry checks on a throwaway Redis (needs `redis-server`) |
| `pnpm check` | TypeScript |

## Project structure

```
api/              Serverless endpoints: game (poll + actions), room lookup, images
lib/              Game rules, request handling, Redis store, AI judge, image index
client/           Every screen of the game, rendered from the room view
shared/           Categories, lots, football squads and the types shared with the client
public/           index.html, styles, fonts and lot images (public/images/<category>/)
server.js         Local server for development
test/             End-to-end tests
```

### Images

Lot pictures live in `public/images/<category>/NN-name.webp` (720 px, WebP). Add a file to a category folder and run `pnpm build` to index it; lots without a picture show a monogram card. Football player photos list their photographer and licence in [`public/images/football-players/CREDITS.csv`](public/images/football-players/CREDITS.csv). The generic category art uses [Microsoft Fluent Emoji](https://github.com/microsoft/fluentui-emoji) (MIT). Fonts are Instrument Serif and Inter under the SIL Open Font Licence (`public/fonts/`).

## License

Code: [MIT](LICENSE) © Aayush Budhathoki. Images of characters, films and players belong to their respective owners and are used here for a non-commercial fan game.
