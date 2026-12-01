/**
 * The one definition of every headline analytics figure: visitors, bots,
 * bounces, leads, lead follow-through, form starts and average time on site.
 *
 * The dashboard tiles, the outcome charts and the PDF report all take their
 * numbers from computeSiteMetrics() and their wording from metricTiles(), so
 * the same rows can never give two different answers on two screens.
 *
 * This file is pure (no Supabase, no React) and is kept byte-identical in
 * 94D_CRM (lib/siteMetrics.ts) and 940-analytics (lib/analytics/siteMetrics.ts).
 * Both repos run the same golden-fixture test against it, so a change to one
 * copy that is not made to the other fails that repo's test run.
 */

export const SITE_METRICS_VERSION = 5;

/* ------------------------------------------------------------------ */
/* Inputs                                                              */
/* ------------------------------------------------------------------ */

export type MetricsRangeKey = "week" | "month" | "year" | "2y";

export interface MetricSession {
  id: string;
  session_start: string;
  duration_seconds: number | null;
  is_bounce: boolean;
  is_bot: boolean;
  user_agent?: string | null;
  referrer?: string | null;
  channel?: string | null;
  landing_page?: string | null;
  city?: string | null;
  region?: string | null;
  /** Two-letter country from the visitor's IP. */
  country?: string | null;
  /** The browser's own IANA time zone (Intl), e.g. America/Chicago. */
  timezone?: string | null;
}

export interface MetricEvent {
  session_id: string | null;
  event_type: string;
  event_target: string | null;
  created_at: string;
}

/**
 * A form send recorded by the site's own server after delivery succeeded
 * (table form_submissions). It does not depend on the visitor's browser
 * running the tracker, so it is the truth for "form sent" on a site that has
 * it. session_id is the tracker visit the browser had, when it had one.
 */
export interface MetricSubmission {
  session_id: string | null;
  form: string;
  created_at: string;
}

/** The only event types the headline figures read. Loaders should fetch just these. */
export const METRIC_EVENT_TYPES = ["lead_submit", "form_start", "social_click"] as const;

export interface MetricBucket {
  label: string;
  start: string;
  end: string;
}

/* ------------------------------------------------------------------ */
/* Definitions                                                         */
/* ------------------------------------------------------------------ */

/** A session counts for at most 30 minutes, so one idle tab cannot dominate the average. */
export const MAX_SESSION_SECONDS = 1800;

export type LeadKind = "form" | "call" | "text" | "email";

const CONTACT_LINK_KIND: Record<string, LeadKind> = {
  phone_click: "call",
  sms_click: "text",
  email_click: "email",
};

/**
 * A lead is a submitted form, or a tap on a phone, text or email link. The
 * tracker records all four as lead_submit; the target says which. A form that
 * was only started is not a lead (that is form_start, counted separately).
 */
export function leadKind(e: Pick<MetricEvent, "event_type" | "event_target">): LeadKind | null {
  if (e.event_type !== "lead_submit") return null;
  return CONTACT_LINK_KIND[e.event_target ?? ""] ?? "form";
}

export const LEAD_KIND_LABEL: Record<LeadKind, string> = {
  form: "Form sent",
  call: "Call tap",
  text: "Text tap",
  email: "Email click",
};

export const METRIC_HELP = {
  visitors:
    "Visits by people in this range. Bots and likely bots are left out. A delivered form from a visitor the tracker could not see (blocked, or Do Not Track) counts as one visit.",
  bots: "Visits from crawlers, link previews and scripts. Not counted anywhere else.",
  avgTime: "Average visit length, each visit capped at 30 minutes. Visits by bots are left out.",
  bounces: "Visits that saw one page and did nothing on it.",
  leads:
    "Visits that ended in a sent form, a call tap, a text tap or an email click. Where the site records its own sends, a form only counts once it was delivered. Started forms do not count. The percentage is out of all visitors.",
  formStarts: "Visits where someone began filling in a form, sent or not.",
} as const;

/* ------------------------------------------------------------------ */
/* Bots that pass the collector's user agent check                     */
/* ------------------------------------------------------------------ */

/**
 * Fetchers the collector's user agent list did not know about when older rows
 * were stored, plus the Claude desktop app's built-in browser (our own checks
 * of a client site). Matched again here so history is reclassified without
 * touching the stored rows.
 */
export const EXTRA_BOT_UA =
  /meta-externalagent|meta-externalfetcher|facebookcatalog|facebot|google-inspectiontool|googleother|google-extended|storebot-google|chrome-lighthouse|gtmetrix|pingdom|uptimerobot|vercel-screenshot|vercelbot|headless|lighthouse|\bclaude\/\d/i;

/**
 * Towns that are, for analytics purposes, hyperscale data centres (Meta, AWS,
 * Google, Microsoft). Real people live in some of them, so a visit from one is
 * only treated as a bot when it also did nothing (see likelyBotReason).
 */
export const DATA_CENTER_CITIES = new Set(
  [
    "prineville", // Meta, OR
    "forest city", // Meta, NC
    "altoona", // Meta, IA
    "papillion", // Meta, NE
    "los lunas", // Meta, NM
    "eagle mountain", // Meta, UT
    "gallatin", // Meta, TN
    "henrico", // Meta, VA
    "boardman", // AWS, OR
    "ashburn", // AWS and others, VA
    "sterling", // AWS, VA
    "council bluffs", // Google, IA
    "the dalles", // Google, OR
    "lenoir", // Google, NC
    "moncks corner", // Google, SC
    "pryor", // Google, OK
    "quincy", // Microsoft, WA
    "boydton", // Microsoft, VA
  ].map((c) => c.toLowerCase())
);

/**
 * A visit that did nothing: one page, no lead, and gone within this many
 * seconds. Meta's link preview renderers hold a page for 27 to 32 seconds
 * (seen on Roofing Reformation, Nov 2026), so the cut sits above that.
 */
const NO_INTERACTION_SECONDS = 45;

/** Idle visits to the same page this close together came from one link being fetched by several servers. */
const BURST_SECONDS = 2;

/* ---- Outdated Chrome ---------------------------------------------- */

/**
 * Chrome updates itself every four weeks, so a real visitor runs a version
 * from the last few months. Scripted browsers ship one Chrome and keep it:
 * the fake ChatGPT, Claude, Gemini and Perplexity referrals on Roofing
 * Reformation (Nov 2026) all ran Chrome 136 to 139 while real visitors ran
 * 156 to 158. A visit this many versions behind current is treated as a bot.
 */
export const CHROME_MAX_VERSIONS_BEHIND = 12;

/**
 * A visit longer than this is left alone by the outdated Chrome and time zone
 * checks. The scripted visits they target leave within about three minutes;
 * a long read is more likely a person on a phone that stopped getting
 * updates, or on a VPN.
 */
const LONG_READ_SECONDS = 600;

/** Chrome 136 shipped 2025-04-29; a new major every 28 days since. */
const CHROME_ANCHOR = { version: 136, at: Date.UTC(2025, 3, 29) };
const CHROME_CYCLE_MS = 28 * 86400000;
const DAY_MS = 86400000;

/**
 * Chromium browsers whose version number lags Chrome's on purpose, plus
 * in-app browsers (Facebook, Instagram and other Android WebViews), which are
 * real people and must never be judged by version.
 */
const CHROME_VERSION_EXEMPT = /; wv\)|samsungbrowser|yabrowser|ucbrowser|huaweibrowser|miuibrowser|electron|fban|fbav|fb_iab|instagram|snapchat|tiktok|musical_ly/i;

/** Chromium major version of a desktop or Android browser, or null when it should not be judged. */
export function chromeMajor(ua: string | null | undefined): number | null {
  if (!ua || CHROME_VERSION_EXEMPT.test(ua)) return null;
  const m = /\bChrome\/(\d+)\./.exec(ua);
  return m ? Number(m[1]) : null;
}

/** The newest Chrome major expected on a date, from the release cadence. */
export function expectedChromeMajor(at: number): number {
  return CHROME_ANCHOR.version + Math.floor((at - CHROME_ANCHOR.at) / CHROME_CYCLE_MS);
}

/**
 * Current Chrome for each visit: the cadence estimate, but never above the
 * newest version actually seen within two weeks of it, so a slipped release
 * cannot make real visitors look old. With little data the bar drops, which
 * only flags less.
 */
function chromeCurrentFor(sessions: MetricSession[]): (s: MetricSession) => number | null {
  const newestByDay = new Map<number, number>();
  for (const s of sessions) {
    const v = chromeMajor(s.user_agent);
    if (v === null) continue;
    const day = Math.floor(new Date(s.session_start).getTime() / DAY_MS);
    newestByDay.set(day, Math.max(newestByDay.get(day) ?? 0, v));
  }
  return (s) => {
    const t = new Date(s.session_start).getTime();
    const day = Math.floor(t / DAY_MS);
    let seen = 0;
    for (let d = day - 14; d <= day + 14; d++) seen = Math.max(seen, newestByDay.get(d) ?? 0);
    return seen ? Math.min(seen, expectedChromeMajor(t)) : null;
  };
}

/* ---- Time zone that does not fit the location ---------------------- */

const ZONES_BY_US_STATE: Record<string, string[]> = (() => {
  const E = "America/New_York", C = "America/Chicago", M = "America/Denver", P = "America/Los_Angeles";
  const z: Record<string, string[]> = {
    AL: [C], AK: ["America/Anchorage", "America/Adak"], AZ: ["America/Phoenix", M], AR: [C], CA: [P], CO: [M], CT: [E],
    DE: [E], DC: [E], FL: [E, C], GA: [E], HI: ["Pacific/Honolulu"], ID: [M, P], IL: [C], IN: [E, C], IA: [C],
    KS: [C, M], KY: [E, C], LA: [C], ME: [E], MD: [E], MA: [E], MI: [E, C], MN: [C], MS: [C], MO: [C], MT: [M],
    NE: [C, M], NV: [P, M], NH: [E], NJ: [E], NM: [M], NY: [E], NC: [E], ND: [C, M], OH: [E], OK: [C], OR: [P, M],
    PA: [E], RI: [E], SC: [E], SD: [C, M], TN: [C, E], TX: [C, M], UT: [M], VT: [E], VA: [E], WA: [P], WV: [E],
    WI: [C], WY: [M], PR: ["America/Puerto_Rico"],
  };
  return z;
})();

/** Countries in North, Central and South America and the Caribbean. */
const AMERICAS = new Set(
  "US CA MX GT BZ SV HN NI CR PA CU JM HT DO PR BS BB TT AG DM GD KN LC VC CO VE GY SR GF EC PE BR BO PY CL AR UY GP MQ AW CW BQ SX BM KY TC VG VI AI MS BL MF PM GL FK".split(" ")
);

const offsetFormatters = new Map<string, Intl.DateTimeFormat | null>();

/** Minutes east of UTC for a time zone at an instant, or null for a zone Intl does not know. */
export function zoneOffsetMinutes(zone: string, at: number): number | null {
  let f = offsetFormatters.get(zone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" });
    } catch {
      f = null;
    }
    offsetFormatters.set(zone, f);
  }
  if (!f) return null;
  const name = f.formatToParts(new Date(at)).find((p) => p.type === "timeZoneName")?.value ?? "";
  const m = /GMT(?:([+-])(\d{2}):(\d{2}))?/.exec(name);
  if (!m) return null;
  return m[1] ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

/**
 * True when the browser's clock cannot belong to where the visit came from: a
 * server clock (UTC), a zone on the wrong continent, or for a US visit a UTC
 * offset that no part of that state uses at that moment. A scripted browser
 * picks its time zone and its proxy separately, so the two rarely agree.
 */
export function timeZoneMismatch(s: MetricSession): boolean {
  const tz = (s.timezone ?? "").trim();
  const country = (s.country ?? "").trim().toUpperCase();
  if (!tz || !country) return false;
  if (/^(utc|gmt|etc\/|universal|zulu)/i.test(tz)) return true;
  const americanZone = tz.startsWith("America/") || tz.startsWith("US/") || (country === "US" && tz.startsWith("Pacific/"));
  if ((country === "US" || country === "CA" || country === "MX") && !americanZone) return true;
  if (!AMERICAS.has(country) && tz.startsWith("America/")) return true;
  if (country !== "US") return false;
  const zones = ZONES_BY_US_STATE[(s.region ?? "").trim().toUpperCase()];
  if (!zones) return false;
  const at = new Date(s.session_start).getTime();
  const own = zoneOffsetMinutes(tz, at);
  if (own === null) return false;
  return !zones.some((z) => zoneOffsetMinutes(z, at) === own);
}

export type LikelyBotReason = "user agent" | "old browser" | "time zone" | "data center" | "same-second burst";

/**
 * Sessions the collector let through but which behave like crawlers or link
 * previews, or are scripted browsers faking a referral (outdated Chrome, or
 * a clock that does not fit the location). Returns a reason per session id.
 * Never applied to a visit that produced a lead.
 */
export function findLikelyBots(sessions: MetricSession[], leadSessionIds: Set<string>): Map<string, LikelyBotReason> {
  const out = new Map<string, LikelyBotReason>();
  const idle = (s: MetricSession) =>
    !leadSessionIds.has(s.id) && s.is_bounce && (s.duration_seconds ?? 0) < NO_INTERACTION_SECONDS;

  // Two or more idle visits to the same landing page within a couple of
  // seconds: one link fetched by several preview servers at once (Meta does
  // this whenever a link is posted or sent in Messenger).
  const idleByPage = new Map<string, number[]>();
  for (const s of sessions) {
    if (s.is_bot || !idle(s)) continue;
    const key = s.landing_page ?? "";
    idleByPage.set(key, [...(idleByPage.get(key) ?? []), new Date(s.session_start).getTime()]);
  }
  const inBurst = (s: MetricSession) => {
    const t = new Date(s.session_start).getTime();
    return (idleByPage.get(s.landing_page ?? "") ?? []).filter((u) => Math.abs(u - t) <= BURST_SECONDS * 1000).length > 1;
  };

  const chromeCurrent = chromeCurrentFor(sessions);
  const outdatedChrome = (s: MetricSession) => {
    const v = chromeMajor(s.user_agent);
    const current = v === null ? null : chromeCurrent(s);
    return v !== null && current !== null && current - v > CHROME_MAX_VERSIONS_BEHIND;
  };

  for (const s of sessions) {
    if (s.is_bot || leadSessionIds.has(s.id)) continue;
    if (s.user_agent && EXTRA_BOT_UA.test(s.user_agent)) {
      out.set(s.id, "user agent");
    } else if (idle(s) && DATA_CENTER_CITIES.has((s.city ?? "").trim().toLowerCase())) {
      out.set(s.id, "data center");
    } else if (idle(s) && inBurst(s)) {
      out.set(s.id, "same-second burst");
    } else if ((s.duration_seconds ?? 0) > LONG_READ_SECONDS) {
      continue;
    } else if (outdatedChrome(s)) {
      out.set(s.id, "old browser");
    } else if (idle(s) && timeZoneMismatch(s)) {
      // A clock that does not fit the location alone can be a person on a
      // VPN or travelling, so it only counts on a visit that left without
      // doing anything.
      out.set(s.id, "time zone");
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Range                                                               */
/* ------------------------------------------------------------------ */

/**
 * Daily buckets for week/month, monthly for year/2y, in the viewer's local
 * time. Every view builds its window from this, so a "last 30 days" figure
 * always starts at the same midnight.
 */
export function rangeBuckets(rangeKey: MetricsRangeKey, now: Date = new Date()): MetricBucket[] {
  const buckets: MetricBucket[] = [];
  if (rangeKey === "week" || rangeKey === "month") {
    const days = rangeKey === "week" ? 7 : 30;
    for (let i = days - 1; i >= 0; i--) {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - i);
      const end = new Date(start);
      end.setDate(end.getDate() + 1);
      buckets.push({ label: `${start.getMonth() + 1}/${start.getDate()}`, start: start.toISOString(), end: end.toISOString() });
    }
  } else {
    const months = rangeKey === "year" ? 12 : 24;
    for (let i = months - 1; i >= 0; i--) {
      const start = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
      buckets.push({ label: start.toLocaleString("en-US", { month: "short" }), start: start.toISOString(), end: end.toISOString() });
    }
  }
  return buckets;
}

function bucketIndex(buckets: MetricBucket[], iso: string): number {
  const t = new Date(iso).getTime();
  for (let i = 0; i < buckets.length; i++) {
    if (t >= new Date(buckets[i].start).getTime() && t < new Date(buckets[i].end).getTime()) return i;
  }
  return -1;
}

/* ------------------------------------------------------------------ */
/* Computation                                                         */
/* ------------------------------------------------------------------ */

export interface OutcomeDay {
  date: string;
  label: string;
  followedThrough: number;
  bounced: number;
  other: number;
}

export interface SiteMetrics {
  version: number;
  buckets: MetricBucket[];
  totals: {
    /** Sessions by people (not unique people: the tracker has no login), plus unseenSends. */
    visitors: number;
    /** Delivered form sends with no tracker visit behind them: each is a person the tracker could not see. */
    unseenSends: number;
    /** is_bot from the collector plus likely bots found here. */
    bots: number;
    botsFlagged: number;
    botsLikely: number;
    bounces: number;
    bounceRate: number;
    /** Sessions with at least one lead. */
    leads: number;
    leadRate: number;
    leadsByKind: Record<LeadKind, number>;
    /** Sessions where a form was started. */
    formStarts: number;
    /** Sessions where a form was sent. Same as leadsByKind.form. */
    formsSent: number;
    /** Sent / started, capped at 100. Null when nothing was started. */
    formCompletion: number | null;
    avgDuration: number;
    durationSamples: number;
    social: number;
    socialCounts: Record<string, number>;
  };
  series: {
    visitors: number[];
    bots: number[];
    avgDuration: number[];
    bounces: number[];
    leads: number[];
    social: number[];
  };
  outcomes: OutcomeDay[];
  /** Row-level detail for tables and for checking a figure by hand. */
  rows: {
    visitors: MetricSession[];
    bots: (MetricSession & { bot_reason: LikelyBotReason | "flagged" })[];
    leads: (MetricEvent & { kind: LeadKind })[];
    /** Delivered sends with no tracker visit behind them (counted as visitors and leads). */
    unseenSends: MetricSubmission[];
    formStarts: MetricEvent[];
    social: MetricEvent[];
  };
}

const pct = (a: number, b: number) => (b ? (a / b) * 100 : 0);

/**
 * `submissions` is null for a site whose server does not record its sends:
 * then a form lead is the tracker's lead_submit (the browser's submit). For a
 * site that does, pass its rows (even when empty): a form lead is then only a
 * delivered send, and the browser's lead_submit for forms is ignored.
 */
export function computeSiteMetrics(
  sessionsIn: MetricSession[],
  eventsIn: MetricEvent[],
  buckets: MetricBucket[],
  submissions: MetricSubmission[] | null = null,
): SiteMetrics {
  const inRange = (iso: string) => bucketIndex(buckets, iso) !== -1;
  const sessions = sessionsIn.filter((s) => inRange(s.session_start));
  const byId = new Map(sessions.map((s) => [s.id, s]));

  // Only events that belong to a session in the window count. An event whose
  // session is missing (beacon raced or was blocked) cannot be attributed to a
  // person and is left out.
  const events = eventsIn.filter((e) => e.session_id && byId.has(e.session_id));

  const serverForms = submissions !== null;
  const sends = (submissions ?? []).filter((x) => inRange(x.created_at));
  const countsAsLead = (e: MetricEvent) => {
    const kind = leadKind(e);
    return kind !== null && !(serverForms && kind === "form");
  };

  const leadSessionsAll = new Set(events.filter(countsAsLead).map((e) => e.session_id as string));
  for (const x of sends) if (x.session_id && byId.has(x.session_id)) leadSessionsAll.add(x.session_id);
  const likely = findLikelyBots(sessions, leadSessionsAll);

  const isPerson = (s: MetricSession) => !s.is_bot && !likely.has(s.id);
  const visitors = sessions.filter(isPerson);
  const botRows = sessions
    .filter((s) => !isPerson(s))
    .map((s) => ({ ...s, bot_reason: s.is_bot ? ("flagged" as const) : (likely.get(s.id) as LikelyBotReason) }));
  const personIds = new Set(visitors.map((s) => s.id));
  const personEvents = events.filter((e) => personIds.has(e.session_id as string));

  // Leads, one per session per kind: a visitor who taps Call twice is one call.
  const leadRows: (MetricEvent & { kind: LeadKind })[] = [];
  const seenLead = new Set<string>();
  // On a site that records its own sends, a form lead is a delivered send (below), never the browser's submit.
  for (const e of personEvents.slice().sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    if (!countsAsLead(e)) continue;
    const kind = leadKind(e) as LeadKind;
    const key = `${e.session_id}|${kind}`;
    if (seenLead.has(key)) continue;
    seenLead.add(key);
    leadRows.push({ ...e, kind });
  }
  // Delivered sends. Linked to a person's visit: that visit's form lead. Linked
  // to a bot's visit: our own scripted tests, left out. No visit: a person the
  // tracker could not see, counted on its own.
  const unseenSends: MetricSubmission[] = [];
  for (const x of sends.slice().sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    const visit = x.session_id ? byId.get(x.session_id) : undefined;
    if (!visit) {
      unseenSends.push(x);
      continue;
    }
    if (!personIds.has(visit.id)) continue;
    const key = `${visit.id}|form`;
    if (seenLead.has(key)) continue;
    seenLead.add(key);
    leadRows.push({ session_id: visit.id, event_type: "form_submission", event_target: x.form, created_at: x.created_at, kind: "form" });
  }

  const leadSessions = new Set(leadRows.map((e) => e.session_id as string));
  const leadsByKind: Record<LeadKind, number> = { form: unseenSends.length, call: 0, text: 0, email: 0 };
  for (const e of leadRows) leadsByKind[e.kind] += 1;

  const formStartRows = personEvents.filter((e) => e.event_type === "form_start");
  const formStartSessions = new Set(formStartRows.map((e) => e.session_id as string));
  // A sent form implies a started one even when the start beacon was lost.
  for (const e of leadRows) if (e.kind === "form") formStartSessions.add(e.session_id as string);
  const formStarts = formStartSessions.size + unseenSends.length;
  const formsSent = leadsByKind.form;

  const social = personEvents.filter((e) => e.event_type === "social_click");
  const socialCounts: Record<string, number> = {};
  for (const e of social) socialCounts[e.event_target || "other"] = (socialCounts[e.event_target || "other"] || 0) + 1;

  const capped = (s: MetricSession) => Math.min(Math.max(s.duration_seconds ?? 0, 0), MAX_SESSION_SECONDS);
  const timed = visitors.filter((s) => typeof s.duration_seconds === "number");
  const avgDuration = timed.length ? timed.reduce((a, s) => a + capped(s), 0) / timed.length : 0;
  const bounces = visitors.filter((s) => !leadSessions.has(s.id) && s.is_bounce).length;
  const totalVisitors = visitors.length + unseenSends.length;
  const totalLeads = leadSessions.size + unseenSends.length;

  const zeros = () => new Array(buckets.length).fill(0) as number[];
  const series = { visitors: zeros(), bots: zeros(), avgDuration: zeros(), bounces: zeros(), leads: zeros(), social: zeros() };
  const durSum = zeros();
  const durN = zeros();
  const outcomes = buckets.map((b) => ({ date: b.start, label: b.label, followedThrough: 0, bounced: 0, other: 0 }));
  for (const s of visitors) {
    const i = bucketIndex(buckets, s.session_start);
    series.visitors[i] += 1;
    if (typeof s.duration_seconds === "number") {
      durSum[i] += capped(s);
      durN[i] += 1;
    }
    if (leadSessions.has(s.id)) {
      series.leads[i] += 1;
      outcomes[i].followedThrough += 1;
    } else if (s.is_bounce) {
      series.bounces[i] += 1;
      outcomes[i].bounced += 1;
    } else {
      outcomes[i].other += 1;
    }
  }
  for (const x of unseenSends) {
    const i = bucketIndex(buckets, x.created_at);
    series.visitors[i] += 1;
    series.leads[i] += 1;
    outcomes[i].followedThrough += 1;
  }
  for (const s of botRows) series.bots[bucketIndex(buckets, s.session_start)] += 1;
  for (const e of social) {
    const i = bucketIndex(buckets, byId.get(e.session_id as string)!.session_start);
    series.social[i] += 1;
  }
  series.avgDuration = durSum.map((v, i) => (durN[i] ? v / durN[i] : 0));

  return {
    version: SITE_METRICS_VERSION,
    buckets,
    totals: {
      visitors: totalVisitors,
      unseenSends: unseenSends.length,
      bots: botRows.length,
      botsFlagged: botRows.filter((s) => s.is_bot).length,
      botsLikely: botRows.filter((s) => !s.is_bot).length,
      bounces,
      bounceRate: pct(bounces, totalVisitors),
      leads: totalLeads,
      leadRate: pct(totalLeads, totalVisitors),
      leadsByKind,
      formStarts,
      formsSent,
      formCompletion: formStarts ? Math.min(100, pct(formsSent, formStarts)) : null,
      avgDuration,
      durationSamples: timed.length,
      social: social.length,
      socialCounts,
    },
    series,
    outcomes,
    rows: { visitors, bots: botRows, leads: leadRows, unseenSends, formStarts: formStartRows, social },
  };
}

/* ------------------------------------------------------------------ */
/* Presentation shared by the dashboard and the report                 */
/* ------------------------------------------------------------------ */

export function fmtDuration(seconds: number): string {
  if (!seconds || !isFinite(seconds)) return "0:00";
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export interface MetricTile {
  key: "visitors" | "bots" | "avgTime" | "bounces" | "leads" | "formStarts";
  label: string;
  value: string;
  sub: string;
  help: string;
}

function leadMix(t: SiteMetrics["totals"]): string {
  const parts = (Object.keys(t.leadsByKind) as LeadKind[])
    .filter((k) => t.leadsByKind[k] > 0)
    .map((k) => `${t.leadsByKind[k]} ${LEAD_KIND_LABEL[k].toLowerCase()}${t.leadsByKind[k] === 1 ? "" : "s"}`);
  return parts.length ? parts.join(", ") : "none yet";
}

/** The headline tiles, worded once. The dashboard and the PDF both render this list. */
export function metricTiles(m: SiteMetrics): MetricTile[] {
  const t = m.totals;
  return [
    {
      key: "visitors",
      label: "Visitors",
      value: t.visitors.toLocaleString("en-US"),
      sub: t.unseenSends ? `bots excluded, ${t.unseenSends} known only from a sent form` : "bots excluded",
      help: METRIC_HELP.visitors,
    },
    {
      key: "bots",
      label: "Bots filtered out",
      value: t.bots.toLocaleString("en-US"),
      sub: t.botsLikely ? `${t.botsLikely} caught by behaviour` : "not counted anywhere",
      help: METRIC_HELP.bots,
    },
    { key: "avgTime", label: "Avg. time on site", value: fmtDuration(t.avgDuration), sub: "per visit, capped at 30 min", help: METRIC_HELP.avgTime },
    { key: "bounces", label: "Bounces", value: `${t.bounces.toLocaleString("en-US")} (${Math.round(t.bounceRate)}%)`, sub: "one page, no action", help: METRIC_HELP.bounces },
    {
      key: "leads",
      label: "Lead follow-through",
      value: `${t.leads.toLocaleString("en-US")} (${Math.round(t.leadRate)}%)`,
      sub: leadMix(t),
      help: METRIC_HELP.leads,
    },
    {
      key: "formStarts",
      label: "Forms started",
      value: t.formStarts.toLocaleString("en-US"),
      sub: t.formCompletion === null ? "none started" : `${t.formsSent} sent (${Math.round(t.formCompletion)}%)`,
      help: METRIC_HELP.formStarts,
    },
  ];
}
