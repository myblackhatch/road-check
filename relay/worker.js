// Road Check: Florida 511 relay (Cloudflare Worker)
//
// FL511 has no public API, and its website's feeds don't allow other sites to read them
// from a browser. This small relay fetches the incident list FL511's own website uses,
// keeps only events along I-95 / Turnpike / JTB between Palm Beach and Jacksonville,
// and hands them to the Road Check app. It asks FL511 at most once a minute no matter
// how often the app checks, and keeps nothing about who asks.
//
// Deploy: Cloudflare dashboard -> Workers & Pages -> Create -> Worker -> Deploy,
// then "Edit code", replace everything with this file, and Deploy again.

const BASE = "https://fl511.com";
// Only these sites may read the relay (your GitHub Pages app).
const ALLOWED_ORIGINS = ["https://myblackhatch.github.io"];
const FRESH_SECONDS = 60;

// Area the app covers (a little wider than the routes).
const BOX = { south: 26.3, north: 30.5, west: -81.8, east: -79.9 };
const COUNTIES = /^(palm beach|martin|st\.? lucie|indian river|brevard|volusia|flagler|st\.? johns|duval)$/i;
const LAYERS = ["Incidents", "Closures", "Congestion", "DisabledVehicles", "Construction", "RoadConditionIncident", "SpecialEvents"];
const COLUMNS = ["region", "county", "roadwayName", "direction", "type", "severity", "description", "startDate", "lastUpdated"];

function listQuery(start) {
  // The same table query FL511's own list page sends (it caps length at 100).
  return JSON.stringify({
    columns: [{ data: null, name: "" }, ...COLUMNS.map((name) => ({ name, s: true })), { data: COLUMNS.length + 1, name: "" }],
    order: [{ column: 8, dir: "asc" }],
    start,
    length: 100,
    search: { value: "" },
  });
}

async function getJson(fetcher, path) {
  const res = await fetcher(BASE + path, {
    headers: { "User-Agent": "Road Check personal relay", Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`FL511 ${path.split("?")[0]}: HTTP ${res.status}`);
  return res.json();
}

const text = (s) =>
  String(s ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, " ").trim();

const DIRS = { northbound: "N", southbound: "S", eastbound: "E", westbound: "W", "both directions": "B", "all directions": "B" };

// FL511 list times look like "12/18/26, 4:03 PM" in Eastern time.
function easternOffsetMin(utcMs) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(utcMs));
  const g = (t) => Number(p.find((x) => x.type === t).value);
  return Math.round((Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute")) - utcMs) / 60000);
}
function parseTime(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4}),?\s+(\d{1,2}):(\d{2})\s*([AP]M)$/i.exec(String(s ?? "").trim());
  if (!m) return null;
  const year = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  const hour = (+m[4] % 12) + (m[6].toUpperCase() === "PM" ? 12 : 0);
  const wall = Date.UTC(year, +m[1] - 1, +m[2], hour, +m[5]);
  let utc = wall - easternOffsetMin(wall) * 60000;
  utc = wall - easternOffsetMin(utc) * 60000; // second pass fixes the hours around a DST switch
  return new Date(utc).toISOString();
}

const CRASH = /\b(crash|collision|rollover|overturned|vehicle fire|car fire|truck fire)\b/i;
function kind(row) {
  return { Closures: "closure", Congestion: "congestion", Construction: "construction", DisabledVehicles: "disabled", RoadConditionIncident: "weather", SpecialEvents: "event" }[row.layerName]
    || (CRASH.test(row.description || "") ? "crash" : "incident");
}

export async function buildEvents(fetcher = fetch, now = Date.now()) {
  const rows = [];
  for (let start = 0, total = Infinity; start < total && start < 2000; start += 100) {
    const page = await getJson(fetcher, `/List/GetData/traffic?query=${encodeURIComponent(listQuery(start))}&lang=en`);
    total = page.recordsTotal ?? 0;
    rows.push(...(page.data || []));
    if (!(page.data || []).length) break;
  }
  const mine = rows.filter((r) => COUNTIES.test(text(r.county)) && r.showOnMap !== false);
  const layers = LAYERS.filter((l) => mine.some((r) => r.layerName === l));
  const feeds = await Promise.all(layers.map((l) => getJson(fetcher, `/map/mapIcons/${l}`)));
  const coords = new Map();
  layers.forEach((l, i) => {
    const m = new Map();
    for (const it of feeds[i].item2 || []) {
      const [lat, lon] = it.location || [];
      if (Number.isFinite(lat) && Number.isFinite(lon)) m.set(Number(it.itemId), [lon, lat]);
    }
    coords.set(l, m);
  });
  const seen = new Set(), events = [];
  for (const r of mine) {
    const at = coords.get(r.layerName)?.get(Number(r.id));
    if (!at || seen.has(Number(r.id))) continue;
    const [lon, lat] = at;
    if (lat < BOX.south || lat > BOX.north || lon < BOX.west || lon > BOX.east) continue;
    seen.add(Number(r.id));
    events.push({
      id: Number(r.id), kind: kind(r), lon: Math.round(lon * 1e5) / 1e5, lat: Math.round(lat * 1e5) / 1e5,
      road: text(r.roadwayName), dir: DIRS[text(r.direction).toLowerCase()] || "", county: text(r.county),
      desc: text(r.description), lanes: text(r.laneDescription), severity: text(r.severity), full: r.isFullClosure === true,
      start: parseTime(r.startDate), updated: parseTime(r.lastUpdated),
    });
  }
  return { fetched: new Date(now).toISOString(), events };
}

function cors(req) {
  const o = req.headers.get("Origin");
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(o) ? o : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    Vary: "Origin",
  };
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors(req) });
    if (req.method !== "GET") return new Response("Method not allowed", { status: 405, headers: cors(req) });
    // One shared copy for everyone, refreshed at most once a minute.
    const cache = caches.default, key = new Request("https://road-check-relay.internal/events");
    let hit = await cache.match(key);
    if (!hit) {
      try {
        const body = JSON.stringify(await buildEvents());
        hit = new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${FRESH_SECONDS}` } });
        ctx.waitUntil(cache.put(key, hit.clone()));
        const last = new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=86400" } });
        ctx.waitUntil(cache.put(new Request("https://road-check-relay.internal/last-good"), last));
      } catch (e) {
        const last = await cache.match(new Request("https://road-check-relay.internal/last-good"));
        if (last) {
          const b = await last.json();
          return new Response(JSON.stringify({ ...b, stale: true, error: String(e.message || e) }), { headers: { ...cors(req), "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify({ error: String(e.message || e) }), { status: 502, headers: { ...cors(req), "Content-Type": "application/json" } });
      }
    }
    return new Response(hit.body, { headers: { ...cors(req), "Content-Type": "application/json", "Cache-Control": "no-store" } });
  },
};
