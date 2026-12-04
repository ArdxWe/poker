# Poker Club

A small web app for recording casual Texas Hold'em games among friends: who bought in, how many chips they left with, and how that ranks over time.

**Live:** https://ardxwe-table.netlify.app/

## What it does

- Seat players at a table and set the **one buy-in** chip amount
- Track each player's **buy-in count** and **chips left**
- Auto-calc net (`chips left − buy-ins × one buy-in`) and keep the table balanced
- **Record** a finished game into the club history
- Rank players by cumulative chips won / lost
- Browse past games
- **Share** a read-only snapshot of a game or club with a short link

On the hosted site, club data is stored in Netlify Blobs. Join with the club password to access the same history on another device. The development server stores its own club data in `.data/clubs.json`.

## What it does not do

- No individual player accounts
- No payments, cash-out, or rake
- Not for organizing gambling — casual friends-only use

## Develop

```bash
npm install
npm test
npm run dev
npm run build
```

## Deploy (Netlify)

The frontend is hosted on Netlify. Netlify Functions serve the club and sharing API.

- Site URL: https://ardxwe-table.netlify.app/
- Build command: `npm run build`
- Publish directory: `dist`
- Source branch: `main`

Build from `main`, then publish `dist` and `netlify/functions` to the production site with the Netlify CLI.

## Todo

- [ ] Ship Android and iOS apps
