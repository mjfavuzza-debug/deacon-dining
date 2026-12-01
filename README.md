# Deacon Plate

An agent for Wake Forest students that answers three questions: where should I eat right now, what should I get, and how does it fit my day. Built by Marco Favuzza for FYS: Fintech and Big Data (Professor Macosko), with Claude.

## What it does

- First visit: sign in with Google (or continue as a guest), then a short setup for body stats and goal (cut, maintain or bulk), calendar, diet, allergies, and favorite or skipped places. Goals come from the Mifflin-St Jeor formula with safe minimums.

- Reads today's menus and nutrition for the Pit, North Dining Hall, Zick's, La Sabrosa and Shorty's from dining.wfu.edu, plus a fixed Chick-fil-A menu.
- Picks the best place that is open and builds a plate that fits your calorie and protein goals.
- Tracks what you eat and your workouts, and adjusts the next meal.
- Chat: type "had the chicken teriyaki at North" or "burned 350 lifting" and it logs it. Claude Haiku answers through a shared relay, so nobody needs their own key. If the AI can't be reached, the buttons and a few simple phrases still work.

## How to open it

Double-click `docs/index.html`. It opens in your browser and works offline with whatever menu was last collected.

## How the pieces fit

| Piece | File | Job |
| --- | --- | --- |
| Collector | `scraper/collect.js` | Downloads the dining pages and saves `docs/menu-data.js` |
| Parser | `scraper/parse.js` | Pulls meals, stations and nutrition out of a page |
| Places | `scraper/locations.js`, `scraper/chains.js` | The list of places, and the Chick-fil-A numbers |
| Brain | `docs/engine.js` | Hours, plate building, tracking, chat actions, the AI prompt |
| Page | `docs/index.html`, `docs/app.js`, `docs/style.css` | What you see, plus the calls to Gemini or Claude |
| Relay | `worker/worker.js`, `docs/config.js` | A Cloudflare Worker that holds the Claude key, reads Google Calendar links, checks Google sign-ins, and stores account profiles in Cloudflare KV (`PROFILES`) |
| Schedule | `.github/workflows/menus.yml` on GitHub | Has GitHub run the collector every morning. A spare copy is in `setup/` |
| Tests | `tests/test.js`, `tests/page-test.js` | Checks that everything still works |

## Updating the menu yourself

With Node 18 or newer installed:

```
node scraper/collect.js
```

## Running the tests

```
node tests/test.js
node tests/worker-test.mjs
```

## AI keys

The Claude key lives only in Cloudflare, as a Worker secret. Never put a key in any file in this folder, because this folder is published on GitHub.

## Known limits

- The dining site only publishes today's menu, so the agent cannot plan tomorrow.
- A few items on the dining site have numbers that cannot be right (pizza slices listed with 82 g of fat). The app marks them and never auto-picks them.
- Subway, Bento Sushi and Village Juice are not included yet. See PLAN.md.
- The menu file in this folder is from the last time it was copied from GitHub. The public link always has today's.
- This is a class project, not medical or nutrition advice.
