/**
 * Format periods, read from what an event's decklists contain rather than from its date:
 * organisers run new sets before release and new ban lists before they take effect.
 *
 * - Set: the newest main set whose cards appear in at least SET_SHARE of the event's
 *   decklists. A set code no config entry knows opens a provisional set after the last one.
 * - Ban waves: an event is past a wave when it is past every earlier wave and none of its
 *   decklists holds a card the wave banned, once those cards had been played in its set or
 *   an earlier one. A wave whose cards no event played, or an event with too few decklists,
 *   goes by the wave's effective date.
 * - Events whose decklists carry no set codes (TopDeck's late-2025 events) fall back to the
 *   newest set released by their date.
 * - Unless their Legends say otherwise: a date-placed event with almost no players on Legends
 *   of its format's two newest sets is on an older format (a Spiritforged Regional Qualifier
 *   in Taiwan, an Origins-only Major in Korea, both in Radiance's months). It takes the newest
 *   set that a real share of its players' Legends come from.
 *
 * Pure: no I/O.
 */

import type { CardSummary } from './event.ts';

export const SET_SHARE = 0.2;

/** Fewer decklists than this and the event's cards prove nothing; it is placed by date. */
export const MIN_DECKLISTS = 30;

/**
 * A date-placed event with fewer than this share of its players on Legends of its format's
 * two newest sets is on an older format. Real events of a format are far above it: across the
 * 2026 Radiance periods every one had 21% or more on Vendetta or Radiance Legends, and the two
 * off-format events had none.
 */
export const OFF_FORMAT_SHARE = 0.05;

/** An event placed by its Legends takes the newest set at least this share of its players' Legends come from. */
export const LEGEND_SET_SHARE = 0.05;

/** Fewer players with a known Legend than this and the Legends prove nothing. */
export const MIN_LEGEND_PLAYERS = 30;

/** `sets[code]`: the Legends first printed in that main set, as in config/legends.json. */
export type LegendsConfig = { sets: Record<string, string[]> };

export type SetConfig = { code: string; name: string; released: string };
export type SetsConfig = { sets: SetConfig[]; supplemental: string[] };
export type Wave = {
  id: string;
  name: string;
  effective: string;
  banned: string[];
  unbanned?: string[];
  /** Banned cards known never to have been played (banned before release), so their absence is no typo. */
  neverPlayed?: string[];
  source?: string;
};
export type BansConfig = { waves: Wave[] };

export type Period = {
  id: string;
  set: string;
  setName: string;
  provisional: boolean;
  /** The latest ban wave in force, or null before the first. */
  wave: string | null;
  label: string;
};

export type Placement = { tid: string; period: string; reason: string; warnings: string[] };

type EventInput = {
  tid: string;
  date: number;
  summary: CardSummary;
  /** Players per Legend name. Only date-placed events use it. */
  legends?: Record<string, number>;
};

export function normaliseName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/^the\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function placeEvents(
  events: EventInput[],
  sets: SetsConfig,
  bans: BansConfig,
  overrides: Record<string, string> = {},
  legendSets: LegendsConfig = { sets: {} },
): { placements: Placement[]; periods: Period[]; warnings: string[] } {
  const order = sets.sets.map((s) => s.code);
  const supplemental = new Set(sets.supplemental);
  const provisional: string[] = [];
  const warnings: string[] = [];

  const rank = (code: string) => (order.includes(code) ? order.indexOf(code) : order.length + provisional.indexOf(code));

  const setOfLegend = new Map<string, string>();
  for (const [code, names] of Object.entries(legendSets.sets)) {
    for (const name of names) setOfLegend.set(normaliseName(name), code);
  }
  /**
   * For a date-placed event: the older set its Legends show it was really played in, with
   * why, or null when they agree with the date (or say too little). A Legend this config
   * does not know counts as new, so a list that is behind can never move an event back.
   */
  const olderFormat = (dateSet: string, legends: Record<string, number> | undefined): { set: string; how: string } | null => {
    const s = order.indexOf(dateSet);
    if (!legends || s < 1) return null;
    const recent = new Set([order[s], order[s - 1]]);
    let total = 0;
    let onRecent = 0;
    const perSet = new Map<string, number>();
    for (const [name, n] of Object.entries(legends)) {
      const code = setOfLegend.get(normaliseName(name));
      total += n;
      if (!code || recent.has(code)) onRecent += n;
      if (code) perSet.set(code, (perSet.get(code) ?? 0) + n);
    }
    if (total < MIN_LEGEND_PLAYERS || onRecent / total >= OFF_FORMAT_SHARE) return null;
    const set = [...perSet]
      .filter(([, n]) => n / total >= LEGEND_SET_SHARE)
      .map(([code]) => code)
      .sort((a, b) => rank(b) - rank(a))[0];
    if (!set) return null;
    const pct = Math.round((100 * onRecent) / total);
    return {
      set,
      how: `placed by its Legends: ${pct}% of ${total} players on ${order[s - 1]} or ${order[s]} Legends, so not ${dateSet}; newest set of its Legends is ${set}`,
    };
  };

  // Pass 1: each event's set.
  const located = events.map((e) => {
    const { decklists, setDecks } = e.summary;
    let set: string | null = null;
    let how = '';
    const coded = Object.keys(setDecks).length > 0;
    if (decklists >= MIN_DECKLISTS && coded) {
      const present = Object.entries(setDecks)
        .filter(([code, n]) => !supplemental.has(code) && n / decklists >= SET_SHARE)
        .map(([code]) => code);
      for (const code of present) {
        if (!order.includes(code) && !provisional.includes(code)) provisional.push(code);
      }
      set = present.sort((a, b) => rank(b) - rank(a))[0] ?? null;
      if (set) how = `${Math.round((100 * setDecks[set]) / decklists)}% of ${decklists} decklists hold ${set} cards`;
    }
    if (!set) {
      set = releasedBy(sets.sets, e.date);
      const older = olderFormat(set, e.legends);
      if (older) return { e, set: older.set, how: older.how, cards: new Set<string>(), readable: false, byLegends: true };
      how = decklists === 0
        ? 'placed by date: no decklists'
        : !coded
          ? 'placed by date: decklists carry no set codes'
          : decklists < MIN_DECKLISTS
            ? `placed by date: only ${decklists} decklists`
            : `placed by date: no main set in ${SET_SHARE * 100}% of decklists`;
    }
    return { e, set, how, cards: new Set(Object.keys(e.summary.cards).map(normaliseName)), readable: decklists >= MIN_DECKLISTS, byLegends: false };
  });

  // A wave can only be told apart by its cards' absence once those cards were in the format:
  // the earliest set in which any event played one of them. Without that, a wave whose cards
  // nobody played yet would count as already past.
  const introducedAt = bans.waves.map((wave) => {
    const keys = wave.banned.map(normaliseName);
    const ranks = located.filter((l) => l.readable && keys.some((k) => l.cards.has(k))).map((l) => rank(l.set));
    return ranks.length ? Math.min(...ranks) : null;
  });

  // Pass 2: ban waves.
  const raw = located.map(({ e, set, how, cards, readable, byLegends }) => {
    const notes: string[] = [];
    let wavesPassed = 0;
    let waveHow = '';
    // An event on an older set than its date's takes only that set's own ban waves: the ones
    // in force before the next set came out, as on the last day it was the format.
    const next = sets.sets[order.indexOf(set) + 1];
    const date = byLegends && next ? Math.min(e.date, Date.parse(next.released) / 1000 - 1) : e.date;
    for (const [i, wave] of bans.waves.entries()) {
      const effective = Date.parse(wave.effective) / 1000;
      const introduced = introducedAt[i];
      if (!readable || introduced === null) {
        if (date < effective) {
          const why = byLegends
            ? `in force when ${set} was the format`
            : readable ? 'its cards appear in no decklist' : e.summary.decklists === 0 ? 'no decklists' : 'too few decklists';
          waveHow = `before the ${wave.effective} bans by date (${why})`;
          break;
        }
      } else if (rank(set) < introduced) {
        waveHow = `before the ${wave.effective} bans: their cards had not reached this set's decklists`;
        break;
      } else {
        const hits = wave.banned.filter((card) => cards.has(normaliseName(card)));
        if (hits.length > 0) {
          waveHow = `still plays ${hits.slice(0, 3).join(', ')} (banned ${wave.effective})`;
          break;
        }
      }
      wavesPassed++;
    }
    if (!waveHow) waveHow = wavesPassed > 0 ? `past every ban up to ${bans.waves[wavesPassed - 1].effective}` : 'before the first ban list';

    const day = 86400;
    for (const [i, wave] of byLegends ? [] : bans.waves.entries()) {
      const effective = Date.parse(wave.effective) / 1000;
      if (i < wavesPassed && e.date < effective - 30 * day) notes.push(`placed after the ${wave.effective} bans but held over 30 days before them`);
      if (i >= wavesPassed && e.date > effective + 14 * day) notes.push(`placed before the ${wave.effective} bans but held over 14 days after them`);
    }
    return { e, set, wavesPassed, reason: `${how}; ${waveHow}`, notes };
  });

  // Period IDs and labels: a set's later ban states get the wave's name added.
  const waveOf = (n: number) => (n === 0 ? null : bans.waves[n - 1]);
  const periodId = (set: string, n: number) => (n === 0 ? set : `${set}+${bans.waves[n - 1].id}`);
  const statesBySet = new Map<string, Set<number>>();
  for (const r of raw) {
    if (!statesBySet.has(r.set)) statesBySet.set(r.set, new Set());
    statesBySet.get(r.set)!.add(r.wavesPassed);
  }
  const allCodes = [...order, ...provisional];
  const periods: Period[] = [];
  for (const code of allCodes) {
    const states = [...(statesBySet.get(code) ?? [])].sort((a, b) => a - b);
    const setName = sets.sets.find((s) => s.code === code)?.name ?? `${code} (unnamed set)`;
    states.forEach((n, i) => {
      const wave = waveOf(n);
      periods.push({
        id: periodId(code, n),
        set: code,
        setName,
        provisional: !order.includes(code),
        wave: wave?.id ?? null,
        label: i === 0 ? setName : `${setName} · ${wave?.name ?? 'no bans'}`,
      });
    });
  }
  for (const code of provisional) warnings.push(`Set code ${code} is in decklists but not in config/sets.json: it has a provisional period until you add it.`);

  const known = new Set(periods.map((p) => p.id));
  const placements = raw.map((r) => {
    const pinned = overrides[r.e.tid];
    if (pinned) {
      const warns = known.has(pinned) ? [] : [`override names unknown period ${pinned}`];
      return { tid: r.e.tid, period: pinned, reason: 'pinned in config/overrides.json', warnings: warns };
    }
    return { tid: r.e.tid, period: periodId(r.set, r.wavesPassed), reason: r.reason, warnings: r.notes };
  });

  // A banned card no decklist ever held is probably misspelt in bans.json — unless the wave
  // took effect before every event kept, when its cards were gone before any of them.
  const readableDates = raw.filter((r) => r.e.summary.decklists >= MIN_DECKLISTS).map((r) => r.e.date);
  const earliest = readableDates.length ? Math.min(...readableDates) : Infinity;
  for (const wave of bans.waves) {
    if (Date.parse(wave.effective) / 1000 <= earliest) continue;
    const neverPlayed = new Set((wave.neverPlayed ?? []).map(normaliseName));
    for (const card of wave.banned) {
      const key = normaliseName(card);
      if (neverPlayed.has(key)) continue;
      const seen = raw.some((r) => Object.keys(r.e.summary.cards).some((n) => normaliseName(n) === key));
      if (!seen && raw.some((r) => r.e.summary.decklists >= MIN_DECKLISTS)) {
        warnings.push(`"${card}" (${wave.id}) appears in no decklist at all: check the spelling in config/bans.json.`);
      }
    }
  }

  return { placements, periods, warnings };
}

function releasedBy(sets: SetConfig[], date: number): string {
  let code = sets[0].code;
  for (const s of sets) if (Date.parse(s.released) / 1000 <= date) code = s.code;
  return code;
}

/**
 * Cards that were in real use and then vanished from every later decklist: likely bans that
 * config/bans.json does not list yet: cards in at least `share` of decklists in one of the
 * `lookback` events before the latest `recent`, and in none of those latest.
 */
export function suspectedBans(
  events: EventInput[],
  bans: BansConfig,
  share = 0.1,
  recent = 2,
  lookback = 3,
): string[] {
  const listed = new Set(bans.waves.flatMap((w) => w.banned.map(normaliseName)));
  const usable = events.filter((e) => e.summary.decklists >= MIN_DECKLISTS).sort((a, b) => a.date - b.date);
  if (usable.length <= recent) return [];
  const tail = usable.slice(-recent);
  const head = usable.slice(-recent - lookback, -recent);
  const peak = new Map<string, number>();
  for (const e of head) {
    for (const [name, n] of Object.entries(e.summary.cards)) {
      peak.set(name, Math.max(peak.get(name) ?? 0, n / e.summary.decklists));
    }
  }
  return [...peak]
    .filter(([name, p]) => p >= share && !listed.has(normaliseName(name)) && tail.every((e) => !e.summary.cards[name]))
    .map(([name]) => name)
    .sort();
}

/** The format in force on a date: the newest set released by then, and how many ban waves had taken effect. */
function formatAt(sets: SetsConfig, bans: BansConfig, date: number): { set: string; waves: number } {
  return {
    set: releasedBy(sets.sets, date),
    waves: bans.waves.filter((w) => Date.parse(w.effective) / 1000 <= date).length,
  };
}

/** When the format in force on `date` began: its set's release or its latest wave, whichever came later. */
function formatStart(sets: SetsConfig, bans: BansConfig, date: number): number {
  const boundaries = [...sets.sets.map((s) => s.released), ...bans.waves.map((w) => w.effective)]
    .map((d) => Date.parse(d) / 1000)
    .filter((t) => t <= date);
  return boundaries.length ? Math.max(...boundaries) : Date.parse(sets.sets[0].released) / 1000;
}

export type LiveFormats = {
  /** Period IDs of the format in force now and the one before it. */
  current: string;
  previous: string | null;
  /** When the previous format began (the current one's start if there is none): fetching starts here, less a margin. */
  previousStart: number;
  /** Whether a period is worth keeping: the current or previous format, or one after them. */
  keeps: (period: Period) => boolean;
};

/**
 * Only the two latest formats matter, and whatever comes next: an upcoming set its cards
 * reveal early in decklists, or a ban list events adopt before it takes effect. Every
 * format before the previous one is history and is not kept.
 */
export function liveFormats(sets: SetsConfig, bans: BansConfig, now: number): LiveFormats {
  const order = sets.sets.map((s) => s.code);
  const id = (f: { set: string; waves: number }) => (f.waves === 0 ? f.set : `${f.set}+${bans.waves[f.waves - 1].id}`);
  const current = formatAt(sets, bans, now);
  const currentStart = formatStart(sets, bans, now);
  const hasPrevious = currentStart > Date.parse(sets.sets[0].released) / 1000;
  const previous = hasPrevious ? formatAt(sets, bans, currentStart - 1) : null;
  const previousStart = hasPrevious ? formatStart(sets, bans, currentStart - 1) : currentStart;
  const floor = previous ?? current;

  // A provisional set is newer than every known one.
  const setRank = (code: string) => (order.includes(code) ? order.indexOf(code) : order.length);
  const waveCount = (wave: string | null) => (wave === null ? 0 : bans.waves.findIndex((w) => w.id === wave) + 1);
  const keeps = (p: Period) => {
    const rank = setRank(p.set);
    const floorRank = setRank(floor.set);
    return rank > floorRank || (rank === floorRank && waveCount(p.wave) >= floor.waves);
  };
  return { current: id(current), previous: previous ? id(previous) : null, previousStart, keeps };
}
