"use client";

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { invalidate, useLiveQuery, unwrap } from "@/hooks/use-live-query";
import { createClient } from "@/lib/supabase/client";
import {
  PHOTO_BUCKET,
  getLocalPreview,
  getUploadsSnapshot,
  releaseLocalPreview,
  settleUploads,
  subscribeUploads,
  type UploadItem,
} from "@/lib/photo-upload";
import type { MarkerPhoto } from "@/types/db";

export type TripPhoto = MarkerPhoto & {
  /** 썸네일 서명 URL (없으면 원본, 업로드 직후엔 로컬 미리보기) */
  thumbUrl: string | null;
  /** 원본 서명 URL. 캐시에 있을 때만 채워짐 → 필요하면 getFullUrl 사용 */
  url: string | null;
  /** 정렬 기준 시각 (taken_at ?? created_at) */
  time: string;
};

// ---------- 서명 URL 캐시 ----------

const TTL_SEC = 60 * 60;
const MARGIN_MS = 5 * 60 * 1000;
const urlCache = new Map<string, { url: string; exp: number }>();
const inflight = new Map<string, Promise<void>>();
const cacheListeners = new Set<() => void>();
let cacheVersion = 0;

function notifyCache() {
  cacheVersion++;
  cacheListeners.forEach((l) => l());
}

function subscribeCache(listener: () => void) {
  cacheListeners.add(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

/** 서명 URL 캐시가 바뀔 때마다 다시 그리기 위한 버전 */
export function useSignedUrlVersion() {
  return useSyncExternalStore(
    subscribeCache,
    () => cacheVersion,
    () => 0
  );
}

function cached(path: string | null | undefined) {
  if (!path) return null;
  const hit = urlCache.get(path);
  return hit && hit.exp - Date.now() > MARGIN_MS ? hit.url : null;
}

/** 캐시에 없는 경로만 묶어서 서명 */
async function signPaths(paths: string[]) {
  const missing = Array.from(new Set(paths.filter((p) => p && !cached(p))));
  const waits = missing.filter((p) => inflight.has(p)).map((p) => inflight.get(p)!);
  const todo = missing.filter((p) => !inflight.has(p));
  for (let i = 0; i < todo.length; i += 100) {
    const chunk = todo.slice(i, i + 100);
    const job = (async () => {
      const { data } = await createClient().storage.from(PHOTO_BUCKET).createSignedUrls(chunk, TTL_SEC);
      const exp = Date.now() + TTL_SEC * 1000;
      let changed = false;
      for (const item of data ?? []) {
        if (!item.path || !item.signedUrl) continue;
        urlCache.set(item.path, { url: item.signedUrl, exp });
        changed = true;
      }
      if (changed) notifyCache();
    })().finally(() => chunk.forEach((p) => inflight.delete(p)));
    chunk.forEach((p) => inflight.set(p, job));
    waits.push(job);
  }
  await Promise.all(waits.map((w) => w.catch(() => {})));
}

/** 같은 화면에서 곧 표시할 썸네일을 한 요청으로 묶는다. */
const thumbnailQueue = new Set<string>();
let thumbnailTimer: ReturnType<typeof setTimeout> | undefined;

export function queuePhotoThumbnail(path: string) {
  if (cached(path) || inflight.has(path)) return;
  thumbnailQueue.add(path);
  if (thumbnailTimer !== undefined) return;
  thumbnailTimer = setTimeout(() => {
    const paths = Array.from(thumbnailQueue);
    thumbnailQueue.clear();
    thumbnailTimer = undefined;
    void signPaths(paths);
  }, 30);
}

/** 경로 하나의 서명 URL (캐시 우선) */
export async function getSignedPhotoUrl(path: string) {
  const hit = cached(path);
  if (hit) return hit;
  await signPaths([path]);
  return cached(path);
}

/** 이미지 로드 실패 시: 캐시를 버리고 다시 서명 */
export async function refreshSignedUrl(path: string) {
  urlCache.delete(path);
  await signPaths([path]);
  return cached(path);
}

/** 원본 URL을 필요할 때 가져온다 */
export function getFullUrl(photo: Pick<MarkerPhoto, "path">) {
  return getSignedPhotoUrl(photo.path);
}

export function peekFullUrl(photo: Pick<MarkerPhoto, "path">) {
  return cached(photo.path);
}

// ---------- 업로드 상태 ----------

const EMPTY: UploadItem[] = [];

/** 진행 중인 업로드 (여행방·마커 기준) */
export function usePhotoUploads(tripId: string, markerId?: string) {
  const all = useSyncExternalStore(subscribeUploads, getUploadsSnapshot, () => EMPTY);
  return useMemo(() => all.filter((it) => it.tripId === tripId && (markerId === undefined || it.markerId === markerId)), [all, tripId, markerId]);
}

// ---------- 메인 훅 ----------

/** 여행방 또는 한 장소의 사진 (실시간). 촬영 시각 오름차순. */
export function useTripPhotos(tripId: string, { markerId, prefetchThumbnails = true }: { markerId?: string; prefetchThumbnails?: boolean } = {}) {
  const tripKey = `photos-trip:${tripId}`;
  const { data: rows, setData: setRows, loading, refresh } = useLiveQuery<MarkerPhoto[]>(
    markerId ? `photos-marker:${tripId}:${markerId}` : tripKey,
    () => {
      const query = createClient().from("marker_photos").select("*").eq("trip_id", tripId);
      if (markerId) query.eq("marker_id", markerId);
      return unwrap(query.order("created_at", { ascending: true }));
    },
    // 사진을 다른 장소로 옮겨도 기존 장소의 목록을 갱신해야 한다.
    [{ table: "marker_photos", filter: `trip_id=eq.${tripId}` }],
    []
  );
  const allUploads = usePhotoUploads(tripId);
  const uploads = useMemo(
    () => markerId ? allUploads.filter((item) => item.markerId === markerId) : allUploads,
    [allUploads, markerId],
  );
  const version = useSignedUrlVersion();

  // 업로드 완료 직후 실시간 반영 전에도 바로 보이도록 합친다
  const merged = useMemo(() => {
    const ids = new Set(rows.map((r) => r.id));
    const extra = uploads.filter((u) => u.status === "done" && u.row && !ids.has(u.row.id)).map((u) => u.row!);
    return extra.length ? [...rows, ...extra] : rows;
  }, [rows, uploads]);

  useEffect(() => {
    // 진행 중인 묶음이 끝난 뒤에 정리해야 진행률(완료/전체)이 유지된다
    if (allUploads.some((u) => u.status !== "done" && u.status !== "error")) return;
    const ids = new Set(rows.map((r) => r.id));
    if (uploads.some((u) => u.status === "done" && u.row && ids.has(u.row.id))) settleUploads(ids);
  }, [rows, uploads, allUploads]);

  useEffect(() => {
    if (!prefetchThumbnails) return;
    const sign = () => {
      const paths = merged.map((r) => r.thumb_path ?? r.path);
      if (paths.some((p) => !cached(p))) signPaths(paths);
    };
    sign();
    // 만료 전에 다시 서명
    const timer = setInterval(sign, 10 * 60 * 1000);
    return () => clearInterval(timer);
  }, [merged, prefetchThumbnails]);

  // 서명 URL이 준비된 사진의 로컬 미리보기는 해제
  useEffect(() => {
    merged.forEach((r) => {
      if (getLocalPreview(r.id) && cached(r.thumb_path ?? r.path)) releaseLocalPreview(r.id);
    });
  }, [merged, version]);

  const photos = useMemo<TripPhoto[]>(() => {
    void version;
    return merged
      .map((r) => ({
        ...r,
        thumbUrl: cached(r.thumb_path ?? r.path) ?? getLocalPreview(r.id) ?? cached(r.path),
        url: cached(r.path),
        time: r.taken_at ?? r.created_at,
      }))
      .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  }, [merged, version]);

  const removeLocal = useCallback(
    (ids: string[]) => {
      settleUploads(new Set(ids));
      setRows((prev) => prev.filter((r) => !ids.includes(r.id)));
      if (markerId) invalidate(tripKey);
    },
    [markerId, setRows, tripKey]
  );
  const patchLocal = useCallback(
    (id: string, next: Partial<MarkerPhoto>) => {
      setRows((prev) => {
        const patched = prev.map((r) => (r.id === id ? { ...r, ...next } : r));
        return markerId ? patched.filter((r) => r.marker_id === markerId) : patched;
      });
      if (markerId) invalidate(tripKey);
    },
    [markerId, setRows, tripKey]
  );

  return { photos, uploads, loading, refresh, removeLocal, patchLocal };
}
