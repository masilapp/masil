"use client";
import {FARE_MODEL_VERSION} from "@/lib/transport-fares";
import { useLanguage } from "@/components/i18n/language-provider";
import { mapConcurrent } from "@/lib/concurrency";
import { getClientLanguage } from "@/lib/i18n/client";

import { useEffect, useState } from "react";
import type { DirectionsMode, DirectionsRoute } from "@/lib/server/directions";
import { arcPath, decodePolyline, type LatLng } from "@/lib/geo";
import { legDeparture } from "@/lib/leg-time";
import { sortItems } from "@/lib/schedule";
import type { Marker, ScheduleItem } from "@/types/db";

export type { DirectionsRoute, DirectionsMode };

const memo = new Map<string, { at: number; p: Promise<unknown> }>();
const MEMO_TTL = 15 * 60e3;
function memoGet(key: string) {
  const m = memo.get(key);
  if (m && Date.now() - m.at < MEMO_TTL) return m.p;
  memo.delete(key);
  return undefined;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function storageGet<T>(key: string, ttlFor: (value: T) => number = () => DAY_MS): T | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return undefined;
    const { at, v } = JSON.parse(raw) as { at: number; v: T };
    return Date.now() - at < ttlFor(v) ? v : undefined;
  } catch {
    return undefined;
  }
}
function storageSet(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify({ at: Date.now(), v }));
  } catch {
    // 저장 공간 부족은 무시
  }
}

const r5 = (p: LatLng) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;

async function post<T>(body: unknown): Promise<T> {
  const res = await fetch("/api/directions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "경로를 찾지 못했어요.");
  return data as T;
}

export function fetchDirections(from: LatLng, to: LatLng, mode: DirectionsMode | "AUTO", departureTime?: string, opts: { fresh?: boolean; quick?: boolean } = {}): Promise<DirectionsRoute | null> {
  const { fresh = false, quick = false } = opts;
  // 대중교통은 출발 시각(지정 없으면 현재 15분 단위)에 따라 결과가 달라진다
  const slot = mode === "TRANSIT" || mode === "AUTO" ? Math.floor(new Date(departureTime ?? Date.now()).getTime() / (15 * 60e3)) : 0;
  const key = `rf:dir:${FARE_MODEL_VERSION}:${getClientLanguage()}:${r5(from)}>${r5(to)}:${mode}:${slot}${departureTime && (mode === "TRANSIT" || mode === "AUTO") ? `:${departureTime}` : ""}`;
  const timeless = mode === "WALK" || mode === "DRIVE";
  const stored = timeless && !fresh ? storageGet<DirectionsRoute | null>(key) : undefined;
  if (stored) return Promise.resolve(stored);
  const memoKey = quick ? `${key}:quick` : key;
  const hit = fresh ? undefined : memoGet(memoKey);
  if (hit) return (hit as Promise<DirectionsRoute | null>).then((route) => {
    const requested = departureTime ? Date.parse(departureTime) : Date.now();
    if (route?.source === "transitous" && route.departureTime && Date.parse(route.departureTime) < requested) { memo.delete(memoKey); return fetchDirections(from, to, mode, departureTime, opts); }
    if (route?.source === "transitous" && route.arrivalTime && Number.isFinite(Date.parse(route.arrivalTime))) return { ...route, durationSec: Math.max(0, Math.round((Date.parse(route.arrivalTime) - requested) / 1000)) };
    return route;
  });
  const p = post<{ route: DirectionsRoute | null }>({ from, to, mode, departureTime, quick })
    .then((d) => {
      if (timeless && d.route && !untranslated(d.route)) storageSet(key, d.route);
      return d.route;
    })
    .catch((e) => {
      memo.delete(memoKey);
      throw e;
    });
  memo.set(memoKey, { at: Date.now(), p });
  return p;
}

export function fetchLegs(points: LatLng[]): Promise<(DirectionsRoute | null)[]> {
  const key = `rf:legs:v2:${FARE_MODEL_VERSION}:${getClientLanguage()}:${points.map(r5).join("|")}`;
  const stored = storageGet<(DirectionsRoute | null)[]>(key);
  if (stored && stored.every((route) => route?.mode !== "TRANSIT")) return Promise.resolve(stored);
  const hit = memoGet(key);
  if (hit) return (hit as Promise<(DirectionsRoute | null)[]>).then((routes) => {
    if (routes.some((route) => route?.source === "transitous" && route.departureTime && Date.parse(route.departureTime) < Date.now())) { memo.delete(key); return fetchLegs(points); }
    return routes;
  });
  const p = post<{ legs: (DirectionsRoute | null)[] }>({ points })
    .then((d) => {
      // 일부 구간이 실패했으면 다음에 다시 시도하도록 저장하지 않는다
      if (d.legs.every((route) => route && route.mode !== "TRANSIT")) storageSet(key, d.legs);
      return d.legs;
    })
    .catch((e) => {
      memo.delete(key);
      throw e;
    });
  memo.set(key, { at: Date.now(), p });
  return p;
}

export type Stop = { item: ScheduleItem; marker: Marker; order: number };

/** 하루 일정에서 지도에 표시할 수 있는 정류장 목록 (일정 순서) */
export function dayStops(items: ScheduleItem[], markers: Marker[], date: string): Stop[] {
  const byId = new Map(markers.map((m) => [m.id, m]));
  const out: Stop[] = [];
  sortItems(items.filter((i) => i.date === date)).forEach((item) => {
    const marker = item.marker_id ? byId.get(item.marker_id) : undefined;
    if (!marker) return;
    const prev = out[out.length - 1];
    if (prev && prev.marker.id === marker.id) return;
    out.push({ item, marker, order: out.length + 1 });
  });
  return out;
}

export type RouteLeg = { from: Stop; to: Stop; path: LatLng[]; route: DirectionsRoute | null; pending?: boolean; /** 경로 계산에 쓴 출발 시각 */ departure?: string };

const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff\uff66-\uff9f]/;
const HANGUL = /[가-힣]/;
/** 한 구간 경로 저장: 일정 시각 기준이라 대중교통도 반나절, 도보·차량은 하루 */
function legStoreKey(from: LatLng, to: LatLng, departure?: string) {
  return `rf:leg:v2:${FARE_MODEL_VERSION}:${getClientLanguage()}:${r5(from)}>${r5(to)}@${departure ?? ""}`;
}
function legStoreGet(key: string): DirectionsRoute | undefined {
  return storageGet<DirectionsRoute>(key, (route) => route.mode === "TRANSIT" ? DAY_MS / 2 : DAY_MS);
}
const TRANSIT_LABEL_FIELDS = ["line", "lineName", "departureStop", "arrivalStop", "headsign", "vehicleName"] as const;

function routeLabels(route: DirectionsRoute) {
  return route.steps.flatMap(({ transit, instruction }) => [
    instruction,
    ...(transit ? TRANSIT_LABEL_FIELDS.map((field) => transit[field]) : []),
  ]).filter((label): label is string => !!label && label.length < 400 && JAPANESE.test(label) && !HANGUL.test(label));
}

function untranslated(route: DirectionsRoute) {
  return getClientLanguage() === "ko" && routeLabels(route).length > 0;
}

function translateRoute(route: DirectionsRoute, labels: Map<string, string>): DirectionsRoute {
  const replace = (text: string | null) => text === null ? null : labels.get(text) ?? text;
  return {
    ...route,
    steps: route.steps.map((step) => {
      const transit = step.transit && { ...step.transit };
      if (transit) {
        for (const field of TRANSIT_LABEL_FIELDS) {
          const original = transit[field];
          const translated = original && labels.get(original);
          if (translated) transit[field] = translated;
        }
      }
      return { ...step, instruction: replace(step.instruction), transit };
    }),
  };
}

async function fetchRouteLabels(routes: DirectionsRoute[], active: () => boolean) {
  const unique = Array.from(new Set(routes.flatMap(routeLabels)));
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += 60) batches.push(unique.slice(i, i + 60));
  const results = await mapConcurrent(batches, 2, async (labels) => {
    if (!active()) return {};
    const result = await post<{ labels: Record<string, string> }>({ labels }).catch(() => null);
    return result?.labels ?? {};
  });
  return new Map(results.flatMap((result) => Object.entries(result)));
}

function legStoreSet(key: string, route: DirectionsRoute) {
  // 번역이 덜 끝난 응답은 저장하지 않고 다음에 다시 받는다
  if (untranslated(route)) return;
  storageSet(key, route);
}

const DAY_LEG_LIMIT = 4;
const dayLegRequests = new Set<Promise<DirectionsRoute | null>>();

async function fetchDayLeg(from: LatLng, to: LatLng, departure: string | undefined, active: () => boolean) {
  while (active() && dayLegRequests.size >= DAY_LEG_LIMIT) {
    await Promise.race(dayLegRequests);
  }
  if (!active()) return null;
  const request = fetchDirections(from, to, "AUTO", departure, { quick: true }).catch(() => null);
  dayLegRequests.add(request);
  try {
    return await request;
  } finally {
    dayLegRequests.delete(request);
  }
}

/**
 * 정류장 사이 실제 이동 경로.
 * 처음엔 추정 곡선으로 바로 그리고, 구간마다 따로 받아 도착하는 대로 실제 경로로 바꾼다.
 * 실패한 구간은 곡선으로 남는다.
 */
export function useDayLegs(stops: Stop[], enabled = true) {
  const [legs, setLegs] = useState<RouteLeg[] | null>(null);
  const [loading, setLoading] = useState(false);
  const { language } = useLanguage();
  const signature = JSON.stringify(stops.map(({ marker, item }) => [marker.id, r5(marker), item.date, item.time]));

  useEffect(() => {
    if (!enabled || stops.length < 2) {
      setLegs(stops.length < 2 ? [] : null);
      setLoading(false);
      return;
    }
    let alive = true;
    const pairs = stops.slice(1).map((to, i) => {
      const from = stops[i];
      return { from, to, departure: legDeparture(from.marker, from.item.date, from.item.time, to.item.date === from.item.date ? to.item.time : null) };
    });
    const initial: RouteLeg[] = pairs.map(({ from, to, departure }) => {
      const cached = legStoreGet(legStoreKey(from.marker, to.marker, departure));
      return cached
        ? { from, to, departure, route: cached, path: cached.polyline ? decodePolyline(cached.polyline) : arcPath(from.marker, to.marker) }
        : { from, to, departure, route: null, path: arcPath(from.marker, to.marker), pending: true };
    });
    setLegs(initial);
    const pendingLegs = initial.flatMap((leg, index) => leg.pending ? [{ leg, index }] : []);
    setLoading(pendingLegs.length > 0);

    const resolveLegs = async () => {
      const needsLabels = await mapConcurrent(pendingLegs, DAY_LEG_LIMIT, async ({ leg, index }) => {
        if (!alive) return null;
        const { from, to, departure } = leg;
        const a = { lat: from.marker.lat, lng: from.marker.lng };
        const b = { lat: to.marker.lat, lng: to.marker.lng };
        const route = await fetchDayLeg(a, b, departure, () => alive);
        if (!alive) return null;
        const key = legStoreKey(a, b, departure);
        if (route) legStoreSet(key, route);
        setLegs((previous) => previous && previous.map((current, i) =>
          i === index ? { ...current, route, path: route?.polyline ? decodePolyline(route.polyline) : current.path, pending: false } : current,
        ));
        return route && untranslated(route) ? { route, index, key } : null;
      });
      if (!alive) return;
      setLoading(false);
      const translatedLegs = needsLabels.filter((leg) => leg !== null);
      if (!translatedLegs.length) return;

      const labels = await fetchRouteLabels(translatedLegs.map(({ route }) => route), () => alive);
      if (!alive || !labels.size) return;
      const updates = new Map(translatedLegs.map(({ route, index, key }) => {
        const next = translateRoute(route, labels);
        legStoreSet(key, next);
        return [index, next] as const;
      }));
      setLegs((previous) => previous && previous.map((leg, index) => {
        const route = updates.get(index);
        return route ? { ...leg, route } : leg;
      }));
    };
    void resolveLegs();
    return () => {
      alive = false;
    };
  }, [signature, enabled, language]); // eslint-disable-line react-hooks/exhaustive-deps

  return { legs, loading };
}
