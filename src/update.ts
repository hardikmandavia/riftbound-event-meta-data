/**
 * Fetches new qualifying events from TopDeck.gg, writes them anonymised under data/, then
 * places every event in a format period and region and rewrites data/index.json and REPORT.md.
 *
 *   npm run update                 events from the last 45 days
 *   npm run update -- --full       every event since Riftbound's release
 *   npm run update -- --reassign   no fetching: re-place events after a config change
 *   npm run update -- --refresh    rewrite events already published
 *
 * Needs TOPDECK_GG_API in the environment (or a .env file) unless --reassign.
 */

import fs from 'node:fs';
import path from 'node:path';
import { buildCardSummary, buildEventFile, rejectReason, SCHEMA, MIN_PLAYERS, type CardSummary, type EventFile, type Rejection } from './event.ts';
import { placeEvents, suspectedBans, type BansConfig, type SetsConfig } from './periods.ts';
import { regionOf, type RegionsConfig } from './regions.ts';
import { eventInfo, searchEvents, sleep, type TopDeckLocation } from './topdeck.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.join(ROOT, 'data');
const FIRST_EVENT = Date.parse('2025-10-01') / 1000;
const RECENT_DAYS = 45;

type Overrides = { period: Record<string, string>; region: Record<string, string>; exclude: string[] };

const args = new Set(process.argv.slice(2));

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

async function fetchEvents(overrides: Overrides): Promise<Rejection[]> {
  const key = apiKey();
  const since = args.has('--full') ? FIRST_EVENT : Math.floor(Date.now() / 1000) - RECENT_DAYS * 86400;
  console.log(`Searching TopDeck for Riftbound Constructed events of ${MIN_PLAYERS}+ players since ${new Date(since * 1000).toISOString().slice(0, 10)}`);
  const events = await searchEvents(key, since, MIN_PLAYERS);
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

function rebuildIndex(overrides: Overrides, rejected: Rejection[] | null): void {
  const sets = readJson<SetsConfig>(path.join(ROOT, 'config', 'sets.json'));
  const bans = readJson<BansConfig>(path.join(ROOT, 'config', 'bans.json'));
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
  }));

  const { placements, periods, warnings } = placeEvents(inputs, sets, bans, overrides.period);
  const byTid = new Map(placements.map((p) => [p.tid, p]));

  const entries = events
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
        url: `https://topdeck.gg/event/${e.tid}`,
      };
    })
    .sort((a, b) => b.date - a.date || a.tid.localeCompare(b.tid));

  const usedPeriods = periods
    .map((p) => ({ ...p, events: entries.filter((e) => e.period === p.id).length }))
    .filter((p) => p.events > 0);

  writePrettyJson(path.join(DATA, 'index.json'), {
    schema: SCHEMA,
    attribution: 'Data provided by TopDeck.gg (https://topdeck.gg)',
    periods: usedPeriods,
    events: entries,
  });

  const suspects = suspectedBans(inputs, bans);
  const lines = [
    '# Last update',
    '',
    `${entries.length} events in ${usedPeriods.length} format periods.`,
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
    '| Date | Event | Players | Region | Period | Why |',
    '|---|---|---|---|---|---|',
    ...entries.map((e) => `| ${new Date(e.date * 1000).toISOString().slice(0, 10)} | ${e.name.replace(/\|/g, '/')} | ${e.players} | ${e.region} | \`${e.period}\` | ${byTid.get(e.tid)!.reason} |`),
  ];
  if (rejected) {
    lines.push('', '## Left out in this run', '', ...(rejected.length ? rejected.map((r) => `- \`${r.tid}\` ${r.name}: ${r.reason}`) : ['None.']));
  }
  fs.writeFileSync(path.join(ROOT, 'REPORT.md'), `${lines.join('\n')}\n`);
  console.log(`Index: ${entries.length} events, ${usedPeriods.length} periods, ${warnings.length} warnings`);
}

const overrides = readJson<Overrides>(path.join(ROOT, 'config', 'overrides.json'));
const rejected = args.has('--reassign') ? null : await fetchEvents(overrides);
rebuildIndex(overrides, rejected);
