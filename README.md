# Riftbound event meta data

Results of large Riftbound Constructed tournaments, fetched from [TopDeck.gg](https://topdeck.gg)
once a day and published here as JSON, so the Riftbound Solo Queue app can read them without
calling TopDeck's API.

**Data provided by [TopDeck.gg](https://topdeck.gg).** Anything showing this data must credit
TopDeck.gg with a visible link, as their [developer terms](https://topdeck.gg/developer-terms) require.

## Which events

Constructed events on TopDeck with **more than 100 players**, **Swiss rounds and a top cut**, and
**best-of-3 matches**, in person or online. An event is only published once every match is reported.

Players are anonymised: no names, no TopDeck IDs and no decklists are published. A player is an index
within one event.

## Files

Read from `https://raw.githubusercontent.com/hardikmandavia/riftbound-event-meta-data/main/<path>`.

| Path | What |
|---|---|
| `data/index.json` | Every event with its date, size, region and format period, and the list of periods. Read this first. |
| `data/events/<tid>.json` | One event's players and matches. Never changes once published, so it can be cached for good. |
| `data/cards/<tid>.json` | How many of an event's decklists held each card and each set. Used to place events in periods. |
| `data/locations.json` | Each event's location as TopDeck gives it. Used to work out regions. |
| `REPORT.md` | What the last run did: each event's period and why, warnings, events left out. |

### `data/events/<tid>.json`

```jsonc
{
  "schema": 1,
  "tid": "budapest-showdown-main-event",   // TopDeck's ID: https://topdeck.gg/event/<tid>
  "name": "Budapest Showdown - Main event",
  "date": 1795852800,                      // start, unix seconds
  "swissRounds": 11,
  "topCut": 8,
  "legends": ["Ornn, Fire Below the Mountain", "..."],
  "playerFields": ["legend", "standing", "wins", "losses", "draws", "opponentWinRate", "gameWinRate", "opponentGameWinRate"],
  "players": [[0, 1, 12, 0, 2, 68.17, 80.56, 60.05], "..."],
  "matchFields": ["round", "player1", "player2", "result", "winnerGames", "loserGames"],
  "matches": [[1, 0, 1, 1, 2, 1], ["Top 8", 0, 7, 2, 2, 0], "..."]
}
```

- `players[i][0]` indexes `legends`; `-1` means TopDeck had no Legend for that player.
- `standing` is the final placing, or `null` for a player TopDeck left out of the standings.
  Players come in standing order.
- The three rates are TopDeck's tiebreakers in percent (OMW%, GW%, OGW%), or `null`.
- `round` is a number in Swiss and TopDeck's label (`"Top 8"`, `"Finals"`, …) in the top cut.
- `result`: `1` player 1 won, `2` player 2 won, `0` draw, `-1` not reported.
- `winnerGames` and `loserGames` are the winner's and loser's game wins; `null` for draws, which TopDeck reports without a score.

### Format periods

Each event belongs to one period: the set it was played with and the ban list it was played under.
Both are read from the decklists, not the date, because organisers often run new sets before
release and new ban lists before they take effect.

- **Set:** the newest set whose cards are in at least 20% of the event's decklists.
- **Ban list:** an event is past a ban wave when none of its decklists holds a card the wave banned.
- Events too old to carry set codes in their decklists (late 2025) are placed by date.

A period's ID is the set code, plus the latest ban wave in force (`VEN+2026-09-18`).

## Keeping it up to date

All in `config/`. Pushing a change there re-places every event; no new data is fetched.

- **New ban list:** add a wave to `config/bans.json` with the banned cards' names exactly as Riot
  prints them. Riot announces bans at [playriftbound.com](https://playriftbound.com/en-us/news/announcements/).
  `REPORT.md` lists cards that were played and have stopped appearing, as a hint to a ban not yet added.
- **New set:** add it to `config/sets.json`. Until you do, its events get a provisional period
  named after the set code, and `REPORT.md` warns about it.
- **Regions:** `config/regions.json` maps countries to NA, EU and CN. An event with no physical
  location is Online; anything else is Other.
- **Corrections:** `config/overrides.json` pins an event's period or region, or excludes it.

## Running it

Needs Node 22.16 or later, and a TopDeck API key as `TOPDECK_GG_API` in the environment or a `.env`
file (the workflow reads it from the repository secret of that name).

```bash
npm test
npm run update                  # events from the last 45 days
npm run update -- --full        # every event since release
npm run update -- --reassign    # no fetching: re-place events after a config change
```

The workflow in `.github/workflows/update.yml` runs the first of these daily at 07:00 UTC and
commits whatever changed. Run it by hand from the Actions tab to choose a mode.
