"use client";
import {FARE_MODEL_VERSION} from "@/lib/transport-fares";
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
  const hit = fresh ? undefined : memoGet(key);
  if (hit) return (hit as Promise<DirectionsRoute | null>).then((route) => {
    const requested = departureTime ? Date.parse(departureTime) : Date.now();
    if (route?.source === "transitous" && route.departureTime && Date.parse(route.departureTime) < requested) { memo.delete(key); return fetchDirections(from, to, mode, departureTime); }
    if (route?.source === "transitous" && route.arrivalTime && Number.isFinite(Date.parse(route.arrivalTime))) return { ...route, durationSec: Math.max(0, Math.round((Date.parse(route.arrivalTime) - requested) / 1000)) };
    return route;
  });
  const p = post<{ route: DirectionsRoute | null }>({ from, to, mode, departureTime, quick })
    .then((d) => {
      if (timeless && d.route) storageSet(key, d.route);
      // 번역을 기다리지 않은 응답은 다른 화면(길찾기)에 재사용하지 않는다
      if (quick && d.route && untranslated(d.route)) memo.delete(key);
      return d.route;
    })
    .catch((e) => {
      memo.delete(key);
      throw e;
    });
  memo.set(key, { at: Date.now(), p });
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

const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff]/;
const HANGUL = /[가-힣]/;
/** 한 구간 경로 저장: 일정 시각 기준이라 대중교통도 반나절, 도보·차량은 하루 */
function legStoreKey(from: LatLng, to: LatLng, departure?: string) {
  return `rf:leg:v2:${FARE_MODEL_VERSION}:${getClientLanguage()}:${r5(from)}>${r5(to)}@${departure ?? ""}`;
}
function legStoreGet(key: string): DirectionsRoute | undefined {
  return storageGet<DirectionsRoute>(key, (route) => route.mode === "TRANSIT" ? DAY_MS / 2 : DAY_MS);
}
/** 한국어 화면인데 역·노선 이름이 아직 일본어로 남아 있는지 */
function untranslated(route: DirectionsRoute) {
  if (getClientLanguage() !== "ko") return false;
  const names = route.steps.flatMap((s) => (s.transit ? [s.transit.line, s.transit.departureStop ?? "", s.transit.arrivalStop ?? ""] : []));
  return names.some((n) => JAPANESE.test(n) && !HANGUL.test(n));
}
function legStoreSet(key: string, route: DirectionsRoute) {
  // 번역이 덜 끝난 응답은 저장하지 않고 다음에 다시 받는다
  if (untranslated(route)) return;
  storageSet(key, route);
}

/**
 * 정류장 사이 실제 이동 경로.
 * 처음엔 추정 곡선으로 바로 그리고, 구간마다 따로 받아 도착하는 대로 실제 경로로 바꾼다.
 * 실패한 구간은 곡선으로 남는다.
 */
export function useDayLegs(stops: Stop[], enabled = true) {
  const [legs, setLegs] = useState<RouteLeg[] | null>(null);
  const [loading, setLoading] = useState(false);
  const signature = stops.map((s) => `${s.marker.id}@${r5(s.marker)}`).join("|");

  useEffect(() => {
    if (!enabled || stops.length < 2) {
      setLegs(stops.length < 2 ? [] : null);
      return;
    }
    let alive = true;
    // 지금 시각이 아니라 일정 시각 기준으로 계산한다 (밤에 보면 첫차 대기 시간이 붙는 문제)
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
    let left = initial.filter((l) => l.pending).length;
    setLoading(left > 0);
    initial.forEach((leg, i) => {
      if (!leg.pending) return;
      const a = { lat: leg.from.marker.lat, lng: leg.from.marker.lng };
      const b = { lat: leg.to.marker.lat, lng: leg.to.marker.lng };
      const key = legStoreKey(a, b, leg.departure);
      const apply = (route: DirectionsRoute | null) =>
        setLegs((prev) => prev && prev.map((l, j) => (j === i ? { ...l, route, path: route?.polyline ? decodePolyline(route.polyline) : l.path, pending: false } : l)));
      fetchDirections(a, b, "AUTO", leg.departure, { quick: true })
        .catch(() => null)
        .then((route) => {
          if (!alive) return;
          if (route) legStoreSet(key, route);
          apply(route);
          if (--left === 0) setLoading(false);
          // 서버가 번역을 기다리지 않고 먼저 돌려준 경우, 번역이 끝날 즈음 한 번 더 받아 이름만 바꾼다
          if (route && untranslated(route))
            setTimeout(() => {
              if (!alive) return;
              fetchDirections(a, b, "AUTO", leg.departure, { fresh: true })
                .then((next) => {
                  if (!alive || !next) return;
                  legStoreSet(key, next);
                  apply(next);
                })
                .catch(() => undefined);
            }, 3500);
        });
    });
    return () => {
      alive = false;
    };
  }, [signature, enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  return { legs, loading };
}
