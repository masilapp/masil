"use client";
import { useTranslation } from "@/components/i18n/language-provider";
/* eslint-disable @next/next/no-img-element */
import { useEffect, useMemo, useState } from "react";
import { AdvancedMarker, useMap } from "@vis.gl/react-google-maps";
import { ImageSquare } from "@/components/icons";
import dynamic from "next/dynamic";
const PhotoViewer=dynamic(()=>import("@/components/album/photo-viewer").then(m=>m.PhotoViewer),{ssr:false});
import { useTrip } from "@/components/trip/trip-provider";
import { queuePhotoThumbnail, useTripPhotos, type TripPhoto } from "@/hooks/use-trip-photos";
import { distanceMeters } from "@/lib/photo-upload";
export type PhotoGroup = {
    key: string;
    lat: number;
    lng: number;
    markerId: string | null;
    photos: TripPhoto[];
};
export type PhotoMarkersLayerProps = {
    /** 표시할 사진. 생략하면 현재 여행방 사진 전체 */
    photos?: TripPhoto[];
    /** 탭했을 때. 생략하면 내장 뷰어로 그 묶음을 연다 */
    onOpen?: (group: PhotoGroup) => void;
    /** 이 줌보다 작으면 숨김 */
    minZoom?: number;
    /** 장소에 연결되지 않은 사진을 묶는 반경(m) */
    clusterMeters?: number;
    /** 장소 핀과 겹치지 않도록 장소 사진 묶음을 위로 띄우는 높이(px) */
    markerLift?: number;
};
/** 장소(마커)별, 또는 GPS 근처끼리 사진을 묶는다 */
export function groupPhotosByPlace(photos: TripPhoto[], markers: {
    id: string;
    lat: number;
    lng: number;
}[], clusterMeters = 60): PhotoGroup[] {
    const byMarker = new Map<string, PhotoGroup>();
    const markersById = new Map(markers.map((marker) => [marker.id, marker]));
    const loose: PhotoGroup[] = [];
    for (const p of photos) {
        const m = p.marker_id ? markersById.get(p.marker_id) : undefined;
        if (m) {
            const g = byMarker.get(m.id) ?? { key: `m:${m.id}`, lat: m.lat, lng: m.lng, markerId: m.id, photos: [] };
            g.photos.push(p);
            byMarker.set(m.id, g);
            continue;
        }
        if (p.lat === null || p.lng === null)
            continue;
        const near = loose.find((g) => distanceMeters(g, { lat: p.lat!, lng: p.lng! }) <= clusterMeters);
        if (near)
            near.photos.push(p);
        else
            loose.push({ key: `p:${p.id}`, lat: p.lat, lng: p.lng, markerId: null, photos: [p] });
    }
    return [...Array.from(byMarker.values()), ...loose];
}
function useZoom() {
    const map = useMap();
    const [zoom, setZoom] = useState<number | null>(null);
    useEffect(() => {
        if (!map)
            return;
        setZoom(map.getZoom() ?? null);
        const l = map.addListener("zoom_changed", () => setZoom(map.getZoom() ?? null));
        return () => l.remove();
    }, [map]);
    return zoom;
}
/** 지도 위 사진 썸네일 마커 레이어 (<Map> 안에 넣어서 사용) */
export function PhotoMarkersLayer({ photos: given, onOpen, minZoom, clusterMeters = 60, markerLift = 44 }: PhotoMarkersLayerProps) {
    const translateUI = useTranslation();
    const { trip, markers } = useTrip();
    const { photos: own, removeLocal, patchLocal } = useTripPhotos(trip.id, { prefetchThumbnails: false });
    const photos = given ?? own;
    const groups = useMemo(() => groupPhotosByPlace(photos, markers, clusterMeters), [photos, markers, clusterMeters]);
    const zoom = useZoom();
    const [open, setOpen] = useState<string | null>(null);
    const openGroup = groups.find((g) => g.key === open);
    const isVisible = minZoom === undefined || zoom === null || zoom >= minZoom;
    useEffect(() => {
        if (!isVisible) return;
        const signCovers = () => {
            for (const group of groups) {
                const cover = group.photos[group.photos.length - 1];
                queuePhotoThumbnail(cover.thumb_path ?? cover.path);
            }
        };
        signCovers();
        const timer = setInterval(signCovers, 10 * 60 * 1000);
        return () => clearInterval(timer);
    }, [groups, isVisible]);
    if (!isVisible)
        return null;
    return (<>
      {translateUI(groups.map((g) => {
            const cover = g.photos[g.photos.length - 1];
            return (<AdvancedMarker key={g.key} position={{ lat: g.lat, lng: g.lng }} zIndex={500} title={translateUI(`사진 ${g.photos.length}장`)} onClick={() => (onOpen ? onOpen(g) : setOpen(g.key))}>
            <div className="relative animate-pop-in" style={{ marginBottom: g.markerId ? markerLift : 0 }}>
              <div className="h-12 w-12 overflow-hidden rounded-full bg-fill shadow-float ring-[3px] ring-white">
                {translateUI(cover.thumbUrl ? (<img src={cover.thumbUrl} alt="" draggable={false} className="h-full w-full object-cover"/>) : (<span className="flex h-full w-full items-center justify-center text-ink-subtle">
                    <ImageSquare className="h-5 w-5"/>
                  </span>))}
              </div>
              {translateUI(g.photos.length > 1 && (<span className="absolute -right-1.5 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-[11px] font-bold text-white ring-2 ring-white tabular">
                  {translateUI(g.photos.length)}
                </span>))}
              <span className="absolute -bottom-1 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rotate-45 rounded-[2px] bg-white"/>
            </div>
          </AdvancedMarker>);
        }))}
      {translateUI(!onOpen && openGroup && (<PhotoViewer photos={openGroup?.photos ?? []} index={openGroup ? 0 : null} onClose={() => setOpen(null)} onDeleted={removeLocal} onPatched={patchLocal}/>))}
    </>);
}
