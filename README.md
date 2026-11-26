# Auction Draft

Real-time multiplayer party game. TypeScript server (Node + `ws`), TypeScript client (bundled with esbuild).

## Run
```
npm install
npm start          # builds the client, then serves http://localhost:3000
```
Open the URL on each phone or browser. One player creates a room, the others join with the 4-letter code.
To play across the internet, deploy to any Node host (Render, Railway, Fly) or run `npx localtunnel --port 3000`.
`PORT=8080 npm start` changes the port. `npm run check` type-checks everything.

## Where things live
- `server/index.ts`  all game rules and room state (server is the single source of truth)
- `shared/types.ts`  the `View` object sent to every client
- `shared/themes.ts` themes and item lists (34+ items per theme; add your own)
- `client/main.ts`   every screen. Layout matches the lot hero, player panels, bid controls pattern
- `public/styles.css` all styling and colour tokens (`:root`)

## Images
The 80 photos from `auction-draft-images.zip` are served locally as optimized WebP files in `public/images/`. The collection entries in `shared/collections.ts` connect each photo to the gallery and the Mixed collection game theme. Original themes reuse matching photos and use text-only entries for items without a matching photo. The ZIP includes the original image source manifest.

## Rules implemented
$20 and 4 slots per player, 3 to 8 players, bidding opens at $1 in turn order (bid or pass, pass = out for that lot),
you cannot bid more than your money minus $1 per other empty slot, full lineups sit out, leftovers fill empty slots free,
secret vote (no self-vote), 3 points for most votes (ties share), 1 for second, multi-round leaderboard.
Edge cases: disconnected players auto-pass and can rejoin (same browser tab), host can skip a turn,
host passes to the next player if the host leaves, lots nobody bids on go to the leftover pile.
