"use client";

import { useEffect } from "react";
import { useLiveQuery } from "@/hooks/use-live-query";
import { getFullUrl, peekFullUrl, useSignedUrlVersion } from "@/hooks/use-trip-photos";
import { createClient } from "@/lib/supabase/client";
import type { MarkerPhoto } from "@/types/db";

type CoverPhoto = Pick<MarkerPhoto, "path" | "marker_id">;

export function useTripCoverPhoto(tripId: string) {
  const { data: photo } = useLiveQuery<CoverPhoto | null>(
    `photo-cover:${tripId}`,
    async () => {
      const { data, error } = await createClient().from("marker_photos")
        .select("path, marker_id").eq("trip_id", tripId).order("created_at", { ascending: false })
        .order("id", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      return data;
    },
    [{ table: "marker_photos", filter: `trip_id=eq.${tripId}` }],
    null,
  );
  useSignedUrlVersion();
  const path = photo?.path;
  useEffect(() => {
    if (!path) return;
    const sign = () => void getFullUrl({ path });
    sign();
    const timer = setInterval(sign, 10 * 60 * 1000);
    return () => clearInterval(timer);
  }, [path]);

  return photo ? { ...photo, url: peekFullUrl(photo) } : null;
}
