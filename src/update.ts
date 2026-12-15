/**
 * Fetches new qualifying events from TopDeck.gg and from BoundRift (UVS Games and Riot's
 * PlayRiftbound organised play), writes them anonymised under data/, then
 * places every event in a format period and region and rewrites data/index.json and REPORT.md.
 *
 *   npm run update                 events from the last 45 days
 *   npm run update -- --full       every event of the formats still kept (see liveFormats)
 *   npm run update -- --reassign   no fetching: re-place events after a config change
 *   npm run update -- --refresh    rewrite events already published
 *
 *   npm run update -- --only=topdeck|boundrift   fetch from one source
 *
 * Needs TOPDECK_GG_API in the environment (or a .env file) to fetch from TopDeck.
 */

import fs from 'node:fs';
import path from 'node:path';
import { buildCardSummary, buildEventFile, rejectReason, SCHEMA, MIN_PLAYERS, type CardSummary, type EventFile, type Rejection } from './event.ts';
import { liveFormats, placeEvents, suspectedBans, type BansConfig, type LegendsConfig, type SetsConfig } from './periods.ts';
import { regionOf, type RegionsConfig } from './regions.ts';
import { eventInfo, searchEvents, sleep, type TopDeckLocation } from './topdeck.ts';
import { eventDetail, eventStandings, fetchEventData, listEvents } from './boundrift.ts';
import {
  boundRiftLocation,
  boundRiftTid,
  buildBoundRiftEventFile,
  buildStandingsEventFile,
  emptyCardSummary,
  rejectData,
  rejectDetail,
  rejectListed,
  rejectStandings,
  standingsLocation,
  STANDINGS_SOURCES,
} from './boundriftEvent.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.join(ROOT, 'data');
const FIRST_EVENT = Date.parse('2025-10-01') / 1000;
const RECENT_DAYS = 45;
/** Events of the previous format can come early: organisers adopt a set or ban list ahead of its date. */
const EARLY_DAYS = 30;

type Overrides = { period: Record<string, string>; region: Record<string, string>; exclude: string[] };

const args = new Set(process.argv.slice(2));
const only = process.argv.find((a) => a.startsWith('--only='))?.slice('--only='.length);

function config() {
  return {
    sets: readJson<SetsConfig>(path.join(ROOT, 'config', 'sets.json')),
    bans: readJson<BansConfig>(path.join(ROOT, 'config', 'bans.json')),
    legends: readJson<LegendsConfig>(path.join(ROOT, 'config', 'legends.json'), { sets: {} }),
  };
}

/** Where fetching starts: 45 days back, or with --full the start of the previous format, less a margin. */
function since(): number {
  const now = Math.floor(Date.now() / 1000);
  if (!args.has('--full')) return now - RECENT_DAYS * 86400;
  const { sets, bans } = config();
  return Math.max(FIRST_EVENT, liveFormats(sets, bans, now).previousStart - EARLY_DAYS * 86400);
}

function readJson<T>(file: string, fallback?: T): T {
  if (!fs.existsSync(file)) {
    if (fallback !== undefined) return fallback;
    throw new Error(`missing ${file}`);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value)}\n`);
}

function writePrettyJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function apiKey(): string {
  if (process.env.TOPDECK_GG_API) return process.env.TOPDECK_GG_API.trim();
  const env = path.join(ROOT, '.env');
  if (fs.existsSync(env)) {
    const match = /^TOPDECK_GG_API=(.*)$/m.exec(fs.readFileSync(env, 'utf8'));
    if (match) return match[1].trim().replace(/^["']|["']$/g, '');
  }
  throw new Error('TOPDECK_GG_API is not set');
}

async function fetchTopDeck(overrides: Overrides): Promise<Rejection[]> {
  const key = apiKey();
  const from = since();
  console.log(`Searching TopDeck for Riftbound Constructed events of ${MIN_PLAYERS}+ players since ${new Date(from * 1000).toISOString().slice(0, 10)}`);
  const events = await searchEvents(key, from, MIN_PLAYERS);
  console.log(`TopDeck returned ${events.length} events`);

  const locationsFile = path.join(DATA, 'locations.json');
  const locations = readJson<Record<string, TopDeckLocation | null>>(locationsFile, {});
  const rejected: Rejection[] = [];

  for (const event of events) {
    if (overrides.exclude.includes(event.TID)) continue;
    const reason = rejectReason(event);
    if (reason) {
      rejected.push({ tid: event.TID, name: event.tournamentName, reason });
      continue;
    }
    const eventFile = path.join(DATA, 'events', `${event.TID}.json`);
    if (fs.existsSync(eventFile) && !args.has('--refresh')) continue;
    writeJson(eventFile, buildEventFile(event));
    writeJson(path.join(DATA, 'cards', `${event.TID}.json`), buildCardSummary(event));
    console.log(`Wrote ${event.TID}`);
    if (!(event.TID in locations) || args.has('--refresh')) {
      await sleep(1300);
      const info = await eventInfo(key, event.TID);
      locations[event.TID] = info.location ?? null;
    }
  }
  writePrettyJson(locationsFile, Object.fromEntries(Object.entries(locations).sort(([a], [b]) => a.localeCompare(b))));
  return rejected;
}

/**
 * BoundRift's UVS and PlayRiftbound events. A finished event that fails the rules is
 * remembered in data/boundrift-rejected.json, so the daily run does not download its rounds
 * again; --refresh asks again.
 */
async function fetchBoundRift(overrides: Overrides): Promise<Rejection[]> {
  const from = new Date(since() * 1000);
  console.log(`Listing BoundRift events of ${MIN_PLAYERS}+ players since ${from.toISOString().slice(0, 10)}`);
  const listed = await listEvents(from, new Date(Date.now() + 86400_000), MIN_PLAYERS);
  console.log(`BoundRift listed ${listed.length} events`);

  const locationsFile = path.join(DATA, 'locations.json');
  const locations = readJson<Record<string, TopDeckLocation | null>>(locationsFile, {});
  const rejectedFile = path.join(DATA, 'boundrift-rejected.json');
  const remembered = readJson<Record<string, string>>(rejectedFile, {});
  const rejected: Rejection[] = [];

  for (const listing of listed) {
    const tid = boundRiftTid(listing.id);
    const name = listing.name;
    if (overrides.exclude.includes(tid)) continue;
    const early = rejectListed(listing);
    if (early) {
      // Other sources and unfinished events are not worth a line in the report.
      if (early.startsWith('no ')) rejected.push({ tid, name, reason: early });
      continue;
    }
    const eventFile = path.join(DATA, 'events', `${tid}.json`);
    if (!args.has('--refresh') && (fs.existsSync(eventFile) || tid in remembered)) {
      if (tid in remembered) rejected.push({ tid, name, reason: remembered[tid] });
      continue;
    }
    try {
      if (STANDINGS_SOURCES.has(listing.source)) {
        const detail = await eventDetail(listing.id);
        const { standings, provisional } = await eventStandings(listing.id);
        const why = rejectStandings(detail, standings, provisional);
        if (why) {
          remember(remembered, tid, why, detail.lifecycleStatus);
          rejected.push({ tid, name, reason: why });
          continue;
        }
        writeJson(eventFile, buildStandingsEventFile(detail, standings));
        writeJson(path.join(DATA, 'cards', `${tid}.json`), emptyCardSummary(tid));
        locations[tid] = standingsLocation(detail);
        delete remembered[tid];
        console.log(`Wrote ${tid} (${detail.source}, standings only) ${detail.nameEn || name}`);
        continue;
      }
      const detail = await eventDetail(listing.id);
      const settings = rejectDetail(detail);
      if (settings) {
        remember(remembered, tid, settings, detail.lifecycleStatus);
        rejected.push({ tid, name, reason: settings });
        continue;
      }
      const data = await fetchEventData(listing.id);
      const results = rejectData(data);
      if (results) {
        remember(remembered, tid, results, data.event.lifecycleStatus);
        rejected.push({ tid, name, reason: results });
        continue;
      }
      writeJson(eventFile, buildBoundRiftEventFile(data));
      writeJson(path.join(DATA, 'cards', `${tid}.json`), emptyCardSummary(tid));
      locations[tid] = boundRiftLocation(data.event);
      delete remembered[tid];
      console.log(`Wrote ${tid} (${data.event.source}) ${name}`);
    } catch (error) {
      // One event failing should not cost the rest; it is tried again on the next run.
      console.log(`Skipped ${tid} ${name}: ${error instanceof Error ? error.message : error}`);
      rejected.push({ tid, name, reason: 'could not be fetched' });
    }
  }
  writePrettyJson(locationsFile, Object.fromEntries(Object.entries(locations).sort(([a], [b]) => a.localeCompare(b))));
  // Only events still in the listing are worth remembering: older ones are never listed again.
  const listedTids = new Set(listed.map((l) => boundRiftTid(l.id)));
  const kept = Object.entries(remembered).filter(([tid]) => listedTids.has(tid));
  writePrettyJson(rejectedFile, Object.fromEntries(kept.sort(([a], [b]) => a.localeCompare(b))));
  return rejected;
}

/** Only a finished event's verdict is final; one still running is asked about again. */
function remember(remembered: Record<string, string>, tid: string, reason: string, status: string | null | undefined): void {
  if (status === 'EVENT_FINISHED' && reason !== 'standings are provisional') remembered[tid] = reason;
}

/** Players per Legend name, for placing an event with no decklists by its Legends. */
function legendCounts(e: EventFile): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const player of e.players) {
    const name = e.legends[player[0]];
    if (name) counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

function rebuildIndex(overrides: Overrides, rejected: Rejection[] | null): void {
  const { sets, bans, legends } = config();
  const regions = readJson<RegionsConfig>(path.join(ROOT, 'config', 'regions.json'));
  const locations = readJson<Record<string, TopDeckLocation | null>>(path.join(DATA, 'locations.json'), {});

  const dir = path.join(DATA, 'events');
  const tids = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((tid) => !overrides.exclude.includes(tid))
    : [];
  const events = tids.map((tid) => readJson<EventFile>(path.join(dir, `${tid}.json`)));
  const inputs = events.map((e) => ({
    tid: e.tid,
    date: e.date,
    summary: readJson<CardSummary>(path.join(DATA, 'cards', `${e.tid}.json`)),
    legends: legendCounts(e),
  }));

  const { placements, periods, warnings } = placeEvents(inputs, sets, bans, overrides.period, legends);
  const byTid = new Map(placements.map((p) => [p.tid, p]));

  // Formats before the previous one are history: their events are deleted, not published.
  const live = liveFormats(sets, bans, Math.floor(Date.now() / 1000));
  const keptIds = new Set(periods.filter(live.keeps).map((p) => p.id));
  const dropped = events.filter((e) => !keptIds.has(byTid.get(e.tid)!.period));
  for (const e of dropped) {
    fs.rmSync(path.join(dir, `${e.tid}.json`), { force: true });
    fs.rmSync(path.join(DATA, 'cards', `${e.tid}.json`), { force: true });
    delete locations[e.tid];
  }
  // A BoundRift event dropped this way would be downloaded again by the next run: remember
  // it as rejected, as fetchBoundRift does for events that fail the rules.
  const rejectedFile = path.join(DATA, 'boundrift-rejected.json');
  const remembered = readJson<Record<string, string>>(rejectedFile, {});
  let rememberedMore = false;
  for (const e of dropped) {
    if (e.source !== 'boundrift' || e.tid in remembered) continue;
    remembered[e.tid] = `plays an older format (${byTid.get(e.tid)!.period})`;
    rememberedMore = true;
  }
  if (rememberedMore) {
    writePrettyJson(rejectedFile, Object.fromEntries(Object.entries(remembered).sort(([a], [b]) => a.localeCompare(b))));
  }
  if (dropped.length) {
    for (const e of dropped) console.log(`Dropped ${e.tid} ${e.name}: ${byTid.get(e.tid)!.reason}`);
    writePrettyJson(path.join(DATA, 'locations.json'), locations);
    console.log(`Dropped ${dropped.length} events from formats before ${live.previous ?? live.current}`);
  }
  const droppedTids = new Set(dropped.map((e) => e.tid));

  const entries = events
    .filter((e) => !droppedTids.has(e.tid))
    .map((e) => {
      const location = locations[e.tid] ?? null;
      const placement = byTid.get(e.tid)!;
      return {
        tid: e.tid,
        name: e.name,
        date: e.date,
        players: e.players.length,
        matches: e.matches.length,
        swissRounds: e.swissRounds,
        topCut: e.topCut,
        region: overrides.region[e.tid] ?? regionOf(location, regions),
        country: location?.country ?? null,
        city: location?.city ?? null,
        period: placement.period,
        file: `events/${e.tid}.json`,
        source: e.source ?? 'topdeck',
        url: e.url ?? `https://topdeck.gg/event/${e.tid}`,
        ...(e.results ? { results: e.results } : {}),
      };
    })
    .sort((a, b) => b.date - a.date || a.tid.localeCompare(b.tid));

  const usedPeriods = periods
    .map((p) => ({ ...p, events: entries.filter((e) => e.period === p.id).length }))
    .filter((p) => p.events > 0);

  writePrettyJson(path.join(DATA, 'index.json'), {
    schema: SCHEMA,
    attribution: 'Data provided by TopDeck.gg (https://topdeck.gg) and BoundRift (https://boundrift.com)',
    periods: usedPeriods,
    events: entries,
  });

  const suspects = suspectedBans(inputs.filter((i) => !droppedTids.has(i.tid)), bans);
  const lines = [
    '# Last update',
    '',
    `${entries.length} events in ${usedPeriods.length} format periods. Current format \`${live.current}\`, previous \`${live.previous ?? 'none'}\`; anything newer is kept too, and older formats are dropped.`,
    '',
    '## Warnings',
    '',
    ...(warnings.length || placements.some((p) => p.warnings.length) || suspects.length
      ? [
          ...warnings.map((w) => `- ${w}`),
          ...placements.flatMap((p) => p.warnings.map((w) => `- \`${p.tid}\`: ${w}`)),
          ...(suspects.length ? [`- Cards that were played and have vanished from the latest events; if any was banned, add it to config/bans.json: ${suspects.join(', ')}`] : []),
        ]
      : ['None.']),
    '',
    '## Periods',
    '',
    '| Period | Label | Events |',
    '|---|---|---|',
    ...usedPeriods.map((p) => `| \`${p.id}\` | ${p.label}${p.provisional ? ' (provisional)' : ''} | ${p.events} |`),
    '',
    '## Events',
    '',
    '| Date | Event | Source | Players | Region | Period | Why |',
    '|---|---|---|---|---|---|---|',
    ...entries.map((e) => `| ${new Date(e.date * 1000).toISOString().slice(0, 10)} | ${e.name.replace(/\|/g, '/')} | ${e.source} | ${e.players} | ${e.region} | \`${e.period}\` | ${byTid.get(e.tid)!.reason} |`),
  ];
  if (rejected) {
    lines.push('', '## Left out in this run', '', ...(rejected.length ? rejected.map((r) => `- \`${r.tid}\` ${r.name}: ${r.reason}`) : ['None.']));
  }
  fs.writeFileSync(path.join(ROOT, 'REPORT.md'), `${lines.join('\n')}\n`);
  console.log(`Index: ${entries.length} events, ${usedPeriods.length} periods, ${warnings.length} warnings`);
}

const overrides = readJson<Overrides>(path.join(ROOT, 'config', 'overrides.json'));
let rejected: Rejection[] | null = null;
if (!args.has('--reassign')) {
  rejected = [];
  if (only !== 'boundrift') rejected.push(...(await fetchTopDeck(overrides)));
  if (only !== 'topdeck') rejected.push(...(await fetchBoundRift(overrides)));
}
rebuildIndex(overrides, rejected);
