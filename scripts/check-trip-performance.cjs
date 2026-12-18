const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

function load(file, dependencies = {}) {
  const exports = {};
  const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  new Function("exports", "require", outputText)(exports, (name) => {
    return Object.hasOwn(dependencies, name) ? dependencies[name] : require(name);
  });
  return exports;
}

const concurrency = load("src/lib/concurrency.ts");
const tick = () => new Promise((resolve) => setImmediate(resolve));

async function checkDayLegs() {
  const state = [];
  let effect, deps, release = [];
  let index = 0;
  let active = 0;
  let peak = 0;
  const labels = [];
  const browserStorage = new Map();
  global.localStorage = { getItem: (key) => browserStorage.get(key), setItem: (key, value) => browserStorage.set(key, value) };
  global.fetch = async (_, request) => {
    const body = JSON.parse(request.body);
    if (body.labels) {
      labels.push(body.labels);
      return { ok: true, json: async () => ({ labels: { 新宿: "신주쿠" } }) };
    }
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => release.push(resolve));
    active--;
    const route = body.from.lat === 2 ? null : {
      mode: "TRANSIT", steps: [{ instruction: null, transit: { line: "新宿" } }],
    };
    return { ok: true, json: async () => ({ route }) };
  };
  const { useDayLegs } = load("src/hooks/use-route.ts", {
    react: {
      useState(initial) {
        const slot = index++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], (next) => { state[slot] = typeof next === "function" ? next(state[slot]) : next; }];
      },
      useEffect(next, dependencies) {
        if (deps && dependencies.every((value, i) => value === deps[i])) return;
        effect?.();
        deps = dependencies;
        effect = next();
      },
    },
    "@/components/i18n/language-provider": { useLanguage: () => ({ language: "ko" }) },
    "@/lib/i18n/client": { getClientLanguage: () => "ko" },
    "@/lib/transport-fares": { FARE_MODEL_VERSION: 1 },
    "@/lib/geo": { arcPath: () => ["fallback"] },
    "@/lib/leg-time": { legDeparture: (_, date, time) => `${date}T${time}:00Z` },
    "@/lib/schedule": {},
    "@/lib/concurrency": concurrency,
  });
  const stops = Array.from({ length: 7 }, (_, i) => ({
    marker: { id: String(i), lat: i, lng: i },
    item: { date: "2026-12-18", time: "10:00" },
  }));
  const render = (items, enabled) => { index = 0; useDayLegs(items, enabled); };
  render(stops, true);
  assert.equal(active, 4);
  assert.ok(state[0].every((leg) => leg.pending));
  release.shift()();
  await tick();
  assert.equal(state[0][0].pending, false);
  assert.equal(state[0][1].pending, true);
  while (release.length) {
    release.splice(0).forEach((resolve) => resolve());
    await tick();
  }
  assert.equal(peak, 4);
  assert.equal(state[1], false);
  assert.deepEqual(labels, [["新宿"]]);
  assert.equal(state[0][0].route.steps[0].transit.line, "신주쿠");
  assert.equal(state[0][2].route, null);
  assert.deepEqual(state[0][2].path, ["fallback"]);

  const changeTime = (time) => stops.map((stop) => ({ ...stop, item: { ...stop.item, time } }));
  render(changeTime("11:00"), true);
  assert.equal(state[0][0].departure, "2026-12-18T11:00:00Z");
  assert.equal(active, 4);
  render(changeTime("12:00"), true);
  assert.equal(active, 4);
  release.shift()();
  await tick();
  assert.equal(active, 4);
  assert.equal(peak, 4);
  assert.equal(state[0][0].departure, "2026-12-18T12:00:00Z");
  assert.ok(state[0][0].pending);
  render([], false);
  release.splice(0).forEach((resolve) => resolve());
  await tick();
  assert.deepEqual(state, [[], false]);
  console.log("PASS: day routes stream in order with a four-request limit, batched labels and stale-response protection");
}

async function checkTranslationEndpoint() {
  let providerCalls = 0;
  let translations = 0;
  const { POST } = load("src/app/api/directions/route.ts", {
    "next/server": { NextResponse: { json: (data, init) => ({ data, status: init?.status ?? 200 }) } },
    "@/lib/supabase/server": { createClient: () => ({ auth: { getClaims: async () => ({ data: { claims: { sub: "test" } } }) } }) },
    "@/lib/server/directions": { takeBudget: () => true, computeAuto: () => { providerCalls++; } },
    "@/lib/i18n/server": { getServerLanguage: () => "ko" },
    "@/lib/server/koreanize": { koreanize: async () => { translations++; return new Map([["新宿", "신주쿠"]]); } },
    "@/lib/concurrency": concurrency,
  });
  const request = (body) => ({ json: async () => body });
  assert.deepEqual((await POST(request({ labels: ["新宿"] }))).data, { labels: { 新宿: "신주쿠" } });
  assert.equal((await POST(request({ labels: [25] }))).status, 400);
  assert.equal((await POST(request({ labels: Array(61).fill("新宿") }))).status, 400);
  assert.equal(translations, 1);
  assert.equal(providerCalls, 0);
  console.log("PASS: translation requests validate input and never call the route provider");
}

async function checkTranslationDeduplication() {
  let calls = 0;
  let finish;
  const { koreanize } = load("src/lib/server/koreanize.ts", {
    "server-only": {},
    "@/lib/server/llm": {
      isLlmConfigured: () => true,
      models: { fast: "test" },
      llm: () => ({ messages: { create: async () => {
        calls++;
        return new Promise((resolve) => { finish = resolve; });
      } } }),
    },
  });
  const first = koreanize(["新宿"]);
  const second = koreanize(["新宿"]);
  await tick();
  assert.equal(calls, 1);
  finish({ content: [{ type: "text", text: '["신주쿠"]' }] });
  for (const result of await Promise.all([first, second])) assert.equal(result.get("新宿"), "신주쿠");
  assert.equal((await koreanize(["新宿"])).get("新宿"), "신주쿠");
  assert.equal(calls, 1);
  console.log("PASS: overlapping translation requests share the pending translation and its cached result");
}

async function checkPhotoQueries() {
  const operations = [];
  const signs = [];
  const effects = [];
  let fetchRows, key;
  const sample = { id: "photo", marker_id: "place", path: "original", thumb_path: "thumbnail", created_at: "2026-12-18" };
  const query = {
    select: (fields) => { operations.push(["select", fields]); return query; },
    eq: (field, value) => { operations.push([field, value]); return query; },
    order: () => query,
    limit: (limit) => { operations.push(["limit", limit]); return query; },
    maybeSingle: async () => ({ data: sample }),
    then: (resolve) => Promise.resolve({ data: [sample] }).then(resolve),
  };
  const client = {
    from: () => query,
    storage: { from: () => ({ createSignedUrls: async (paths) => {
      signs.push(paths);
      return { data: paths.map((path) => ({ path, signedUrl: path + "-signed" })) };
    } }) },
  };
  const dependencies = {
    react: {
      useMemo: (fn) => fn(), useCallback: (fn) => fn, useEffect: (fn) => effects.push(fn),
      useSyncExternalStore: () => [],
    },
    "@/hooks/use-live-query": {
      useLiveQuery: (nextKey, nextFetch) => {
        key = nextKey;
        fetchRows = nextFetch;
        return { data: key.startsWith("photo-cover") ? sample : [sample] };
      },
      unwrap: async (pending) => (await pending).data,
    },
    "@/lib/supabase/client": { createClient: () => client },
    "@/lib/photo-upload": { getLocalPreview: () => null },
  };
  const photos = load("src/hooks/use-trip-photos.ts", dependencies);
  photos.useTripPhotos("trip", { markerId: "place" });
  await fetchRows();
  assert.equal(key, "photos-marker:trip:place");
  assert.deepEqual(operations.slice(-2), [["trip_id", "trip"], ["marker_id", "place"]]);
  const cleanups = effects.splice(0).map((run) => run());
  await tick();
  cleanups.forEach((cleanup) => cleanup?.());
  assert.deepEqual(signs, [["thumbnail"]]);

  photos.useTripPhotos("trip", { prefetchThumbnails: false });
  await fetchRows();
  assert.equal(key, "photos-trip:trip");
  const albumCleanups = effects.splice(0).map((run) => run());
  await tick();
  albumCleanups.forEach((cleanup) => cleanup?.());
  assert.deepEqual(signs, [["thumbnail"]]);
  photos.queuePhotoThumbnail("visible-a");
  photos.queuePhotoThumbnail("visible-a");
  photos.queuePhotoThumbnail("visible-b");
  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.deepEqual(signs.at(-1), ["visible-a", "visible-b"]);

  const { useTripCoverPhoto } = load("src/hooks/use-trip-cover-photo.ts", {
    ...dependencies, "@/hooks/use-trip-photos": photos,
  });
  useTripCoverPhoto("trip");
  await fetchRows();
  assert.deepEqual(operations.slice(-3), [["select", "path, marker_id"], ["trip_id", "trip"], ["limit", 1]]);
  const coverCleanup = effects.shift()();
  await tick();
  coverCleanup();
  assert.deepEqual(signs.at(-1), ["original"]);
  console.log("PASS: place photos are scoped, visible thumbnails are batched and the report requests one original");
}

(async () => {
  await checkDayLegs();
  await checkTranslationEndpoint();
  await checkTranslationDeduplication();
  await checkPhotoQueries();
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
