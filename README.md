# Riftbound event meta data

Results of large Riftbound Constructed tournaments, fetched once a day and published here as
JSON, so the Riftbound Solo Queue app can read them without calling anyone's API. Two sources:

- **[TopDeck.gg](https://topdeck.gg)**, through its API: community and online events.
- **[BoundRift](https://boundrift.com)**, through its public read-only API: official organised
  play, run on [UVS Games](https://uvsgames.com)' platform and, from late 2026, Riot's own
  [PlayRiftbound](https://events.playriftbound.com) (Regional Qualifiers and Championships,
  Showdowns, store events). Its TopDeck events are not taken from it: they come from TopDeck.
  **China's official events** (its `loltcg` source) are taken for their **final standings
  alone**: they publish each player's rank and Legend but no matches, records or top cut, so
  they say who played what and who finished where, never who beat whom. They are marked
  `"results": "standings"`.

**Data provided by [TopDeck.gg](https://topdeck.gg) and [BoundRift](https://boundrift.com).**
Anything showing this data must credit both with a visible link; TopDeck's
[developer terms](https://topdeck.gg/developer-terms) require it.

## Which events

Constructed events with **at least 50 players**, **at least 5 Swiss rounds, or at least 3
and a top cut** (an event without a cut has `topCut: 0`), and
**best-of-3 matches**, in person or online. An event is only published once every match is reported.

**Only the formats that matter are kept:** the one in force now, the one before it, and anything
newer that events are already playing — an upcoming set whose cards show up in online events'
decklists once they are all revealed, or a ban list organisers adopt ahead of its date. Events of
older formats are deleted when the format two back ends, and are never fetched.

Players are anonymised: no names, no player IDs and no decklists are published. A player is an index
within one event.

## Files

Read from `https://raw.githubusercontent.com/hardikmandavia/riftbound-event-meta-data/main/<path>`.

| Path | What |
|---|---|
| `data/index.json` | Every event with its date, size, region and format period, and the list of periods. Read this first. |
| `data/events/<tid>.json` | One event's players and matches. Never changes once published, so it can be cached for good. |
| `data/cards/<tid>.json` | How many of an event's decklists held each card and each set. Used to place events in periods. |
| `data/locations.json` | Each event's location: as TopDeck gives it, or BoundRift's venue coordinates. Used to work out regions. |
| `data/boundrift-rejected.json` | BoundRift events that finished and did not qualify, with why, so they are not downloaded again. |
| `REPORT.md` | What the last run did: each event's period and why, warnings, events left out. |

### `data/events/<tid>.json`

```jsonc
{
  "schema": 1,
  "tid": "budapest-showdown-main-event",   // TopDeck's ID, or "br-<id>" for BoundRift's
  "source": "topdeck",                     // or "boundrift"; absent on older TopDeck files
  "url": "https://topdeck.gg/event/...",   // the event's own page; absent on older TopDeck files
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

- `players[i][0]` indexes `legends`; `-1` means the source had no Legend for that player.
- `standing` is the final placing (for BoundRift's events, the placing after Swiss), or `null`
  for a player the source left out of the standings.
  Players come in standing order.
- The three rates are the source's tiebreakers in percent (OMW%, GW%, OGW%), or `null`.
- `round` is a number in Swiss and a label in the top cut: TopDeck's own (`"Top 8"`,
  `"Finals"`, …), or for BoundRift the size of the field the round starts with (`"Top 8"`,
  `"Top 4"`, `"Top 2"`).
- `result`: `1` player 1 won, `2` player 2 won, `0` draw, `-1` not reported.
- `winnerGames` and `loserGames` are the winner's and loser's game wins; `null` for draws.
- `"results": "standings"` (in the file and its index entry) marks a standings-only event:
  `matches` is empty, `swissRounds` and `topCut` are `0`, and every player's record and
  tiebreakers are `null`. Absent on events with matches. Use these for Legend shares and
  placings, not for win rates. Their region is `CN`; the city comes from the English name.

### Format periods

Each event belongs to one period: the set it was played with and the ban list it was played under.
Both are read from the decklists, not the date, because organisers often run new sets before
release and new ban lists before they take effect.

- **Set:** the newest set whose cards are in at least 20% of the event's decklists.
- **Ban list:** an event is past a ban wave when none of its decklists holds a card the wave banned.
- Events with no readable decklists are placed by date, using `released` in `config/sets.json`
  and each wave's `effective` date: TopDeck's late-2025 events, whose cards carry no set codes,
  and every BoundRift event, which comes without decklists. BoundRift's events are official
  organised play, which follows Riot's dates, so for them the date is the right answer.

A period's ID is the set code, plus the latest ban wave in force (`VEN+2026-09-18`).

## Keeping it up to date

All in `config/`. Pushing a change there re-places every event; no new data is fetched.

- **New ban list:** add a wave to `config/bans.json` with the banned cards' names exactly as Riot
  prints them. Riot announces bans at [playriftbound.com](https://playriftbound.com/en-us/news/announcements/).
  `REPORT.md` lists cards that were played and have stopped appearing, as a hint to a ban not yet added.
- **New set:** add it to `config/sets.json` **with its release date, before it comes out**. TopDeck
  events with its cards get a provisional period until it is added, and `REPORT.md` warns about
  it; BoundRift events cannot be warned about, so without the entry they are filed under the
  previous set.
- **Regions:** `config/regions.json` maps countries to NA, EU and CN. An event with no physical
  location is Online; anything else is Other.
- **Corrections:** `config/overrides.json` pins an event's period or region, or excludes it.

## Running it

Needs Node 22.16 or later, and a TopDeck API key as `TOPDECK_GG_API` in the environment or a `.env`
file (the workflow reads it from the repository secret of that name).

```bash
npm test
npm run update                  # events from the last 45 days
npm run update -- --full        # every event of the kept formats
npm run update -- --reassign    # no fetching: re-place events after a config change
npm run update -- --only=boundrift   # fetch from one source (or --only=topdeck)
```

The workflow in `.github/workflows/update.yml` runs the first of these daily at 07:00 UTC and
commits whatever changed. Run it by hand from the Actions tab to choose a mode.
