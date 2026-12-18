"use client";
import { useMountOnOpen } from "@/hooks/use-mount-on-open";
import { useTranslation } from "@/components/i18n/language-provider";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { AdvancedMarker, ColorScheme, Map, RenderingType, useMap, useMapsLibrary } from "@vis.gl/react-google-maps";
import { MapCameraControls } from "@/components/map/map-camera-controls";
import { ChevronLeft, Footprints, Loader2, LocateFixed, Play, Plus, RotateCw, Search, Settings, X } from "@/components/icons";
import { BottomSheet } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { AssistantFab } from "@/components/assistant/assistant-fab";
import { useTrip } from "@/components/trip/trip-provider";
import type { AddPlacePreset } from "@/components/map/add-place-sheet";
import { DateFilter } from "@/components/map/date-filter";
import { DayRouteLayer } from "@/components/map/day-route-layer";
import { DayFollow } from "@/components/map/day-follow";
import dynamic from "next/dynamic";
import type {DirectionsTarget} from "@/components/map/directions-panel";
const DirectionsPanel=dynamic(()=>import("@/components/map/directions-panel").then(m=>m.DirectionsPanel),{ssr:false});
import { ClusteredMarkers } from "@/components/map/clustered-markers";
import { ResultPin } from "@/components/map/marker-pin";
import { PlaceSearch, searchPlacesByText, type FoundPlace } from "@/components/map/place-search";
import { useScheduleItems } from "@/hooks/use-trip-data";
import { dayStops, useDayLegs } from "@/hooks/use-route";
import { tripDays } from "@/lib/date";
import { GOOGLE_MAPS_MAP_ID } from "@/lib/env";
import { dayColor, mapLeftInset } from "@/lib/geo";
import { guessCategory } from "@/lib/place-category";
import type { Marker } from "@/types/db";
import { MAP_STYLES, mapTypeForStyle, normalizeMapStyle } from "@/lib/map-styles";
const SearchPlaceSheet = dynamic(() => import("@/components/map/search-place-sheet").then((m) => m.SearchPlaceSheet), { ssr: false });
const AddPlaceSheet = dynamic(() => import("@/components/map/add-place-sheet").then((m) => m.AddPlaceSheet), { ssr: false });
const MarkerSheet = dynamic(() => import("@/components/map/marker-sheet").then((m) => m.MarkerSheet), { ssr: false });
const PlaceResults = dynamic(() => import("@/components/map/place-results").then((m) => m.PlaceResults), { ssr: false });
const OfflineMapPanel = dynamic(() => import("@/components/map/offline-map-panel").then((m) => m.OfflineMapPanel), { ssr: false });
const DEFAULT_CENTER = { lat: 35.681236, lng: 139.767125 };
function FitToMarkers({ markers, trigger }: {
    markers: Marker[];
    trigger: string;
}) {
    const map = useMap();
    const done = useRef<string | null>(null);
    useEffect(() => {
        if (!map || markers.length === 0 || done.current === trigger)
            return;
        done.current = trigger;
        if (markers.length === 1) {
            map.panTo({ lat: markers[0].lat, lng: markers[0].lng });
            map.setZoom(15);
            map.panBy(-mapLeftInset() / 2, 0);
            return;
        }
        const bounds = new google.maps.LatLngBounds();
        markers.forEach((m) => bounds.extend({ lat: m.lat, lng: m.lng }));
        map.fitBounds(bounds, { top: 170, bottom: 160, left: 48 + mapLeftInset(), right: 48 });
    }, [map, markers, trigger]);
    return null;
}
/** 시트에 가려지지 않도록 화면 위쪽 1/3 지점으로 이동 */
function usePanAbove() {
    const map = useMap();
    return useCallback((p: {
        lat: number;
        lng: number;
    }, minZoom = 15) => {
        if (!map)
            return;
        if ((map.getZoom() ?? 0) < minZoom)
            map.setZoom(minZoom);
        map.panTo(p);
        const h = map.getDiv().clientHeight;
        setTimeout(() => map.panBy(-Math.round(mapLeftInset() / 2), Math.round(h * 0.18)), 60);
    }, [map]);
}
function MyLocationButton() {
    const translateUI = useTranslation();
    const map = useMap();
    const [busy, setBusy] = useState(false);
    return (<button type="button" aria-label={translateUI("내 위치")} className="solid-panel lg:glass-panel press flex h-10 w-10 items-center justify-center rounded-xl text-ink" onClick={() => {
            setBusy(true);
            navigator.geolocation?.getCurrentPosition((pos) => {
                map?.panTo({ lat: pos.coords.latitude, lng: pos.coords.longitude });
                map?.setZoom(16);
                setBusy(false);
            }, () => setBusy(false), { enableHighAccuracy: true, timeout: 8000 });
        }}>
      <LocateFixed weight={busy ? "fill" : "bold"} className={busy ? "h-[18px] w-[18px] animate-pulse text-primary" : "h-[18px] w-[18px]"}/>
    </button>);
}
/** 줌 임계값을 넘을 때만 리렌더 (줌 중 매 프레임 마커 전체 렌더 방지) */
function useZoomedOut(threshold = 13) {
    const map = useMap();
    const [out, setOut] = useState(true);
    useEffect(() => {
        if (!map)
            return;
        const update = () => setOut((map.getZoom() ?? 12) < threshold);
        update();
        const l = map.addListener("zoom_changed", update);
        return () => l.remove();
    }, [map, threshold]);
    return out;
}
export type MapExtensions = {
    overlay?: React.ReactNode;
    topRight?: React.ReactNode;
    markerSheetChildren?: (marker: Marker) => React.ReactNode;
    markerSheetActions?: (marker: Marker) => React.ReactNode;
    floating?: React.ReactNode;
    layers?: {
        key: string;
        label: string;
        visible: boolean;
        onChange: (v: boolean) => void;
    }[];
};
export function TripMap({ extensions, addPreset, onAddPresetConsumed, directionTarget, onDirectionConsumed, }: {
    extensions?: MapExtensions;
    addPreset?: AddPlacePreset | null;
    onAddPresetConsumed?: () => void;
    directionTarget?: DirectionsTarget | null;
    onDirectionConsumed?: () => void;
}) {
    const translateUI = useTranslation();
    const { trip, markers, dateFilter, setDateFilter, focusMarkerId, setFocusMarkerId } = useTrip();
    const { data: items } = useScheduleItems(trip.id);
    const map = useMap();
    const panAbove = usePanAbove();
    const zoomedOut = useZoomedOut();
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [adding, setAdding] = useState(false);
    const mountAddSheet = useMountOnOpen(adding);
    const [preset, setPreset] = useState<AddPlacePreset | null>(null);
    const [searching, setSearching] = useState(false);
    const [results, setResults] = useState<{
        places: FoundPlace[];
        label: string;
        /** 글자로 검색한 결과일 때만: 이 지역에서 재검색에 다시 쓴다 */
        query?: string;
        origin: {
            lat: number;
            lng: number;
        } | null;
    } | null>(null);
    const [activeResult, setActiveResult] = useState(0);
    const [directions, setDirections] = useState<DirectionsTarget | null>(null);
    const [detailPlace, setDetailPlace] = useState<FoundPlace | null>(null);
    const mountPlaceSheet = useMountOnOpen(Boolean(detailPlace));
    const [menuOpen, setMenuOpen] = useState(false);
    const [layersOpen, setLayersOpen] = useState(false);
    const [showRoute, setShowRoute] = useState(true);
    const camera = useRef<{center: google.maps.LatLngLiteral; zoom: number; tilt: number; heading: number} | null>(null);
    const [mapStyle, setMapStyle] = useState("standard");
    // 다른 탭의 스크롤 위치가 남아 있지 않게 맨 위로 (문서 스크롤 자체는 막지 않는다: 다른 탭 스크롤이 막히는 문제가 있었다)
    useEffect(() => {
        window.scrollTo(0, 0);
    }, []);
    useEffect(() => { try {
        const saved=localStorage.getItem("rf:map-style");
        const resolved = normalizeMapStyle(saved);
        setMapStyle(resolved);
        if (saved !== resolved) localStorage.setItem("rf:map-style", resolved);
    }
    catch { } }, []);
    const chooseStyle = (value: string) => { setMapStyle(value); try {
        localStorage.setItem("rf:map-style", value);
    }
    catch { } };
    useEffect(() => {
        if (!directionTarget)
            return;
        setSelectedId(null);
        setDirections(directionTarget);
        onDirectionConsumed?.();
    }, [directionTarget, onDirectionConsumed]);
    const days = useMemo(() => tripDays(trip.start_date, trip.end_date), [trip.start_date, trip.end_date]);
    const dayIndex = dateFilter ? days.indexOf(dateFilter) : -1;
    const stops = useMemo(() => (dayIndex >= 0 && dateFilter ? dayStops(items, markers, dateFilter) : []), [items, markers, dateFilter, dayIndex]);
    const stopOrder = useMemo(() => new globalThis.Map(stops.map((s) => [s.marker.id, s.order])), [stops]);
    const visible = useMemo(() => {
        if (!dateFilter)
            return markers;
        if (dateFilter === "none")
            return markers.filter((m) => !m.date_tag);
        // 날짜를 고르면 그날 일정에 넣은 장소만 순서대로 보여 준다 (일정이 비어 있을 때만 날짜 태그로 대신)
        if (stopOrder.size)
            return markers.filter((m) => stopOrder.has(m.id));
        return markers.filter((m) => m.date_tag === dateFilter);
    }, [markers, dateFilter, stopOrder]);
    const { legs } = useDayLegs(stops, stops.length > 1);
    /** 일정 따라가기: 지금 보고 있는 정류장 번호 (null이면 꺼짐) */
    const [follow, setFollow] = useState<number | null>(null);
    const followNextDay = useRef<number | null>(null);
    useEffect(() => {
        setFollow(followNextDay.current);
        followNextDay.current = null;
    }, [dateFilter]);
    useEffect(() => {
        if (follow !== null && follow >= stops.length)
            setFollow(stops.length ? stops.length - 1 : null);
    }, [follow, stops.length]);
    const following = follow !== null && Boolean(stops[follow]);
    const nextDay = useMemo(() => {
        if (dayIndex < 0) return null;
        const markerIds = new Set(markers.map((marker) => marker.id));
        const daysWithStops = new Set(items.filter((item) => item.marker_id && markerIds.has(item.marker_id)).map((item) => item.date));
        return days.slice(dayIndex + 1).find((day) => daysWithStops.has(day)) ?? null;
    }, [dayIndex, days, items, markers]);
    /** 3D 진입 지점: 선택한 장소 → 화면 중심에서 가장 가까운 보이는 장소 */
    const focusTarget = useCallback(() => {
        const picked = visible.find((m) => m.id === selectedId);
        if (picked)
            return { lat: picked.lat, lng: picked.lng };
        const c = map?.getCenter();
        if (!c || !visible.length)
            return null;
        let best = visible[0];
        let bestD = Infinity;
        for (const m of visible) {
            const d = (m.lat - c.lat()) ** 2 + ((m.lng - c.lng()) * Math.cos((c.lat() * Math.PI) / 180)) ** 2;
            if (d < bestD) {
                bestD = d;
                best = m;
            }
        }
        return { lat: best.lat, lng: best.lng };
    }, [visible, selectedId, map]);
    useEffect(() => {
        if (focusMarkerId) {
            setSelectedId(focusMarkerId);
            setFocusMarkerId(null);
        }
    }, [focusMarkerId, setFocusMarkerId]);
    useEffect(() => {
        if (addPreset) {
            setPreset(addPreset);
            setAdding(true);
            onAddPresetConsumed?.();
        }
    }, [addPreset, onAddPresetConsumed]);
    const selected = markers.find((m) => m.id === selectedId) ?? null;
    const mountMarkerSheet = useMountOnOpen(Boolean(selected));
    useEffect(() => {
        if (selected)
            panAbove({ lat: selected.lat, lng: selected.lng });
    }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps
    const activePlace = results?.places[activeResult] ?? null;
    /** 이 지역에서 재검색한 직후엔 사용자가 맞춘 화면을 그대로 둔다 */
    const keepView = useRef(false);
    useEffect(() => {
        if (keepView.current) {
            keepView.current = false;
            return;
        }
        if (activePlace)
            panAbove({ lat: activePlace.lat, lng: activePlace.lng }, 14);
    }, [activePlace?.id]); // eslint-disable-line react-hooks/exhaustive-deps
    const placesLib = useMapsLibrary("places");
    /** 검색 결과를 띄운 뒤 사용자가 지도를 직접 움직였는지 (그때만 재검색 버튼을 띄운다) */
    const [moved, setMoved] = useState(false);
    const [researching, setResearching] = useState(false);
    const researchReq = useRef(0);
    const searchQuery = results?.query;
    useEffect(() => {
        setMoved(false);
        if (!map || !searchQuery)
            return;
        // 손으로 끌기·두 손가락 확대·휠·두 번 탭만 센다. 결과 카드를 넘길 때의 자동 이동은 세지 않는다
        let gesture = false;
        const mark = () => {
            gesture = true;
        };
        const onTouch = (e: TouchEvent) => {
            if (e.touches.length > 1)
                gesture = true;
        };
        const div = map.getDiv();
        div.addEventListener("wheel", mark, { passive: true, capture: true });
        div.addEventListener("touchstart", onTouch, { passive: true, capture: true });
        div.addEventListener("dblclick", mark, { capture: true });
        const drag = map.addListener("dragstart", mark);
        const idle = map.addListener("idle", () => {
            if (!gesture)
                return;
            gesture = false;
            setMoved(true);
        });
        return () => {
            div.removeEventListener("wheel", mark, { capture: true });
            div.removeEventListener("touchstart", onTouch, { capture: true });
            div.removeEventListener("dblclick", mark, { capture: true });
            drag.remove();
            idle.remove();
        };
    }, [map, searchQuery, results]);
    const searchThisArea = async () => {
        if (!placesLib || !map || !results?.query)
            return;
        const query = results.query;
        const label = results.label;
        const id = ++researchReq.current;
        setResearching(true);
        try {
            const places = await searchPlacesByText(placesLib, query, { bounds: map.getBounds(), center: map.getCenter(), restrict: true });
            if (id !== researchReq.current)
                return;
            keepView.current = true;
            setSelectedId(null);
            setDetailPlace(null);
            setActiveResult(0);
            setResults({ places, label, query, origin: centerNow() });
        }
        catch {
            if (id === researchReq.current)
                setResults({ places: [], label, query, origin: centerNow() });
        }
        finally {
            if (id === researchReq.current)
                setResearching(false);
        }
    };
    const center = trip.dest_lat != null && trip.dest_lng != null ? { lat: trip.dest_lat, lng: trip.dest_lng } : DEFAULT_CENTER;
    const compact = zoomedOut && visible.length > 6;
    const inDirections = Boolean(directions);
    // 검색 결과나 길찾기를 열면 따라가기는 끝낸다
    useEffect(() => {
        if (results || inDirections)
            setFollow(null);
    }, [results, inDirections]);
    // 따라가기 단계가 바뀌면 지금 장소와 다음 장소가 함께 보이게 카메라를 옮긴다
    const followLeg = following ? legs?.[follow!] ?? null : null;
    /** 마지막으로 카메라를 맞춘 단계 (경로·이름 번역이 늦게 도착해도 같은 단계면 다시 움직이지 않는다) */
    const fitted = useRef<string | null>(null);
    useEffect(() => {
        if (follow === null)
            fitted.current = null;
    }, [follow]);
    useEffect(() => {
        if (!map || follow === null)
            return;
        const cur = stops[follow];
        if (!cur)
            return;
        const next = stops[follow + 1];
        const step = `${follow}:${cur.marker.id}:${next?.marker.id ?? ""}`;
        const routed = Boolean(followLeg && !followLeg.pending && followLeg.path.length);
        if (fitted.current === `${step}:${routed}`)
            return;
        const sameStep = fitted.current?.startsWith(`${step}:`) ?? false;
        fitted.current = `${step}:${routed}`;
        if (sameStep) {
            // 같은 단계에서 실제 경로가 늦게 도착: 화면 안에 다 보이면 그대로 둔다
            const view = map.getBounds();
            if (!routed || !followLeg || (view && followLeg.path.every((p) => view.contains(p))))
                return;
        }
        const wide = window.matchMedia("(min-width: 1024px)").matches;
        const padding = { top: wide ? 190 : 270, bottom: wide ? 260 : 340, left: 40 + mapLeftInset(), right: wide ? 96 : 60 };
        if (!next) {
            const h = map.getDiv().clientHeight;
            map.panTo({ lat: cur.marker.lat, lng: cur.marker.lng });
            if ((map.getZoom() ?? 0) < 15)
                map.setZoom(15);
            map.panBy(-Math.round(mapLeftInset() / 2), Math.round(h * (wide ? 0.1 : 0.18)));
            return;
        }
        const bounds = new google.maps.LatLngBounds();
        (followLeg?.path.length ? followLeg.path : [cur.marker, next.marker]).forEach((p) => bounds.extend({ lat: p.lat, lng: p.lng }));
        bounds.extend({ lat: cur.marker.lat, lng: cur.marker.lng });
        bounds.extend({ lat: next.marker.lat, lng: next.marker.lng });
        map.fitBounds(bounds, padding);
    }, [map, follow, followLeg, stops]); // eslint-disable-line react-hooks/exhaustive-deps
    /** 강조할 경로 구간: 따라가기 중엔 다음 이동, 일정 장소를 고르면 들어오고 나가는 구간 */
    const focusLegs = useMemo(() => {
        if (following)
            return follow! < stops.length - 1 ? [follow!] : [follow! - 1];
        const order = selectedId ? stopOrder.get(selectedId) : undefined;
        return order ? [order - 2, order - 1].filter((i) => i >= 0 && i < stops.length - 1) : null;
    }, [following, follow, selectedId, stopOrder, stops.length]);
    /** 따라가기 중엔 지금·다음 장소만 이름을 펼쳐 가까운 핀끼리 겹치지 않게 한다 */
    const followExpanded = useMemo(() => (following ? new Set([stops[follow!]?.marker.id, stops[follow! + 1]?.marker.id].filter((id): id is string => !!id)) : null), [following, follow, stops]);
    /** 핀 번호: 같은 장소가 하루에 두 번 나오면(숙소 등) 따라가기 중엔 지금 단계에서 가장 가까운 순번을 쓴다 */
    const pinOrder = useMemo(() => {
        if (follow === null)
            return stopOrder;
        const best = new globalThis.Map<string, number>();
        const score = (i: number) => (i >= follow ? i - follow : 1000 + follow - i);
        stops.forEach((s, i) => {
            const prev = best.get(s.marker.id);
            if (prev === undefined || score(i) < score(prev - 1))
                best.set(s.marker.id, s.order);
        });
        return best;
    }, [follow, stops, stopOrder]);
    const pickMarker = useCallback((id: string) => {
        const order = pinOrder.get(id);
        if (follow !== null && order)
            setFollow(order - 1);
        else
            setSelectedId(id);
    }, [follow, pinOrder]);
    // 지도 화면에서는 문서 스크롤을 막는다 (키보드·시트로 화면이 밀려 지도가 어긋나는 문제)
    useEffect(() => {
        const html = document.documentElement;
        html.dataset.lockScroll = "true";
        const prev = html.style.overflow;
        html.style.overflow = "hidden";
        return () => {
            delete html.dataset.lockScroll;
            html.style.overflow = prev;
        };
    }, []);
    const centerNow = () => {
        const c = map?.getCenter();
        return c ? { lat: c.lat(), lng: c.lng() } : null;
    };
    const savePlace = (p: FoundPlace) => {
        setDetailPlace(null);
        const existing = markers.find((m) => m.place_id === p.id);
        if (existing) {
            setResults(null);
            setSelectedId(existing.id);
            return;
        }
        setPreset({
            name: p.name,
            address: p.address,
            lat: p.lat,
            lng: p.lng,
            placeId: p.id,
            category: guessCategory(p.types),
        });
        setAdding(true);
    };
    return (<div className="map-screen bg-[#f4f4f1]" data-map-root data-map-style={mapStyle}>
      <Map reuseMaps colorScheme={mapStyle === "dark" ? ColorScheme.DARK : ColorScheme.LIGHT} mapTypeId={mapTypeForStyle(mapStyle)} mapId={GOOGLE_MAPS_MAP_ID} defaultCenter={camera.current?.center ?? center} defaultZoom={camera.current?.zoom ?? 12} defaultTilt={camera.current?.tilt ?? 0} defaultHeading={camera.current?.heading ?? 0} onCameraChanged={e => { camera.current = {center:e.detail.center, zoom:e.detail.zoom, tilt:e.detail.tilt, heading:e.detail.heading}; }} renderingType={RenderingType.VECTOR} headingInteractionEnabled tiltInteractionEnabled gestureHandling="greedy" disableDefaultUI clickableIcons={false} className="map-canvas" onClick={() => {
            setSelectedId(null);
        }}>
        {!inDirections && <ClusteredMarkers markers={visible} selectedId={following && !selectedId ? stops[follow!].marker.id : selectedId} stopOrder={pinOrder} orderColor={dayIndex >= 0 ? dayColor(dayIndex) : undefined} onSelect={pickMarker} compact={stops.length ? zoomedOut : compact} expanded={followExpanded} dimmed={Boolean(results)} clusterStops={zoomedOut && !stops.length}/>}
        {translateUI(!inDirections &&
            results?.places.map((p, i) => (<AdvancedMarker key={p.id} position={{ lat: p.lat, lng: p.lng }} zIndex={i === activeResult ? 2000 : 1500} onClick={() => {
                    setActiveResult(i);
                    setDetailPlace(p);
                }}>
              <ResultPin selected={i === activeResult} label={translateUI(p.name)} index={results.places.length > 1 ? i : undefined}/>
            </AdvancedMarker>)))}
        {translateUI(!inDirections && showRoute && stops.length > 1 && <DayRouteLayer legs={legs} color={dayColor(dayIndex)} focus={focusLegs}/>)}
        {translateUI(directions && <DirectionsPanel target={directions} onClose={() => setDirections(null)}/>)}
        {translateUI(extensions?.overlay)}
      </Map>
      <FitToMarkers markers={visible} trigger={`${trip.id}:${dateFilter ?? "all"}`}/>

      <AnimatePresence>
        {!inDirections && (<motion.div key="top" initial={{ y: -16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -16, opacity: 0 }} className="pointer-events-none absolute inset-x-0 top-0 z-10 px-3 pt-map-top lg:pl-[var(--side-w)]">
            <div className="pointer-events-auto mt-2 flex items-center gap-2 lg:mt-3">
              <Link href="/trips" aria-label={translateUI("여행 목록")} className="solid-panel press flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-2xl lg:hidden">
                <ChevronLeft className="h-5 w-5"/>
              </Link>
              <button type="button" onClick={() => setSearching(true)} className="solid-panel lg:glass-panel press flex h-[52px] min-w-0 flex-1 items-center gap-2.5 rounded-2xl px-4 text-left">
                <Search weight="bold" className="h-5 w-5 shrink-0 text-primary"/>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold text-ink-muted">{translateUI("장소·맛집 검색")}</span>
                  <span className="block truncate text-[11px] font-medium text-ink-subtle">
                    {trip.name}{translateUI(" · 저장 ")}{translateUI(visible.length)}{translateUI("곳")}</span>
                </span>
              </button>
              {extensions?.topRight}
            </div>
            <div className="pointer-events-auto mt-2.5"><DateFilter /></div>
            <AnimatePresence>
              {translateUI(stops.length > 1 && !results && (<motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} className="pointer-events-auto mt-0.5 flex flex-wrap gap-2">
                  <Link href={`/trips/${trip.id}/story?date=${dateFilter}`} className="press flex h-10 items-center gap-2 rounded-full bg-night px-1.5 pr-4 text-[13px] font-bold text-white shadow-float">
                    <span className="flex h-7 w-7 items-center justify-center rounded-full" style={{ backgroundColor: dayColor(dayIndex) }}>
                      <Play className="h-3.5 w-3.5 text-night"/>
                    </span>
                    Day {translateUI(dayIndex + 1)}{translateUI("루트 재생")}<span className="font-semibold text-white/50">{translateUI(stops.length)}{translateUI("곳")}</span>
                  </Link>
                  <button type="button" aria-pressed={following} onClick={() => { setSelectedId(null); setFollow(following ? null : 0); }} className={following ? "press glass-active flex h-10 items-center gap-2 rounded-full px-1.5 pr-4 text-[13px] font-bold text-ink" : "press glass-panel flex h-10 items-center gap-2 rounded-full px-1.5 pr-4 text-[13px] font-bold text-ink"} style={following ? { boxShadow: `inset 0 0 0 1.5px ${dayColor(dayIndex)}, inset 0 1px 0 #fff, 0 1px 2px rgba(15,23,42,0.08)` } : undefined}>
                    <span className="flex h-7 w-7 items-center justify-center rounded-full" style={{ backgroundColor: dayColor(dayIndex) }}>
                      <Footprints weight="fill" className="h-3.5 w-3.5 text-night"/>
                    </span>
                    {translateUI("일정 따라가기")}
                  </button>
                </motion.div>))}
            </AnimatePresence>
            {/* 이 지역에서 재검색: 높이를 차지하지 않게 가운데에 띄운다 */}
            <div className="relative h-0">
              <AnimatePresence>
                {results?.query && (moved || researching) && (<motion.div key="research" initial={{ opacity: 0, y: -8, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -8, scale: 0.96 }} transition={{ type: "spring", stiffness: 520, damping: 34 }} className="absolute inset-x-0 top-2 z-10 flex justify-center">
                    <button type="button" onClick={searchThisArea} disabled={researching} className="press pointer-events-auto flex h-10 items-center gap-1.5 whitespace-nowrap rounded-full bg-white pl-3.5 pr-4 text-[13.5px] font-bold text-primary shadow-float ring-1 ring-black/5 disabled:opacity-80">
                      {researching ? <Loader2 className="h-4 w-4 animate-spin"/> : <RotateCw className="h-4 w-4"/>}
                      {translateUI("이 지역에서 재검색")}
                    </button>
                  </motion.div>)}
              </AnimatePresence>
            </div>
            {/* 지도 버튼: 카카오맵·네이버지도처럼 오른쪽 위에 작은 버튼으로 */}
            <div className="mt-2 flex justify-end">
              <div className="pointer-events-auto flex flex-col items-end gap-1.5">
                <MapCameraControls focusTarget={focusTarget}/>
                <MyLocationButton />
              </div>
            </div>
          </motion.div>)}
      </AnimatePresence>

      {translateUI(!inDirections && !results && (<div className={following ? "absolute bottom-nav-offset right-3 z-10 hidden flex-col items-end gap-2.5 lg:flex" : "absolute bottom-nav-offset right-3 z-10 flex flex-col items-end gap-2.5"}>
          <Suspense fallback={null}><AssistantFab/></Suspense>
          <button type="button" aria-label={translateUI(menuOpen ? "지도 메뉴 닫기" : "지도 메뉴 열기")} aria-expanded={menuOpen} className="press flex h-[52px] w-[52px] items-center justify-center rounded-full bg-brand text-white shadow-[0_12px_28px_-10px_rgba(59,130,246,0.85)]" onClick={() => {
                setMenuOpen((v) => !v);
            }}>
            {translateUI(menuOpen ? <X className="h-6 w-6"/> : <Plus className="h-6 w-6"/>)}
          </button>
        </div>))}

      <AnimatePresence>
        {following && !selectedId && !inDirections && !results && (<DayFollow key="follow" stops={stops} legs={legs} index={follow!} color={dayColor(dayIndex)} dayNumber={dayIndex + 1} nextDayNumber={nextDay ? days.indexOf(nextDay) + 1 : null} onIndex={setFollow} onNextDay={() => {
                if (!nextDay)
                    return;
                followNextDay.current = 0;
                setDateFilter(nextDay);
            }} onDetails={setSelectedId} onClose={() => setFollow(null)}/>)}
      </AnimatePresence>

      <AnimatePresence>
        {translateUI(results && !inDirections && (<PlaceResults key="results" origin={results.origin} places={results.places} label={translateUI(results.label)} active={activeResult} onActive={setActiveResult} onClose={() => setResults(null)} onSave={savePlace} onDirections={(p) => setDirections({
                name: p.name,
                lat: p.lat,
                lng: p.lng,
                placeId: p.id,
            })} onDetails={setDetailPlace}/>))}
      </AnimatePresence>

      <PlaceSearch open={searching} onClose={() => setSearching(false)} onPick={(p) => {
            setSelectedId(null);
            setActiveResult(0);
            setResults({ places: [p], label: p.name, origin: centerNow() });
        }} onResults={(places, label, query) => {
            setSelectedId(null);
            setActiveResult(0);
            setResults({ places, label, query, origin: centerNow() });
            if (places.length > 1 && map) {
                const b = new google.maps.LatLngBounds();
                places.forEach((p) => b.extend(p));
                map.fitBounds(b, { top: 150, bottom: 260, left: 40 + mapLeftInset(), right: 40 });
            }
        }} onPickMarker={(id) => {
            setResults(null);
            setSelectedId(id);
        }}/>

      {mountAddSheet && <AddPlaceSheet open={adding} onOpenChange={setAdding} preset={preset} onCreated={(m) => {
            setResults(null);
            setSelectedId(m.id);
        }}/>}
      {mountPlaceSheet && <SearchPlaceSheet place={detailPlace} onClose={() => setDetailPlace(null)} onSave={savePlace} onDirections={(p) => {
            setDetailPlace(null);
            setDirections({
                name: p.name,
                lat: p.lat,
                lng: p.lng,
                placeId: p.id,
            });
        }}/>}
      <BottomSheet open={menuOpen} onOpenChange={setMenuOpen} title={translateUI("지도 도구")} description={translateUI("여행 장소와 주변 정보를 빠르게 찾아요")}>
        <div className="grid grid-cols-2 gap-3 [&_button]:min-h-14 [&_button]:w-full [&_button]:justify-start [&_button]:rounded-2xl [&_button]:bg-fill [&_button]:p-4 [&_button]:text-left [&_button]:text-sm [&_button]:font-semibold [&_button]:shadow-none [&_a]:min-h-14" onClick={(e) => { if ((e.target as HTMLElement).closest("button,a"))
        setMenuOpen(false); }}>
          <button type="button" className="flex items-center gap-3" onClick={() => { setPreset(null); setAdding(true); }}><Plus className="h-5 w-5 text-primary"/>{translateUI("장소 추가")}</button>
          {translateUI(extensions?.floating)}
          <button type="button" className="flex items-center gap-3" onClick={() => setLayersOpen(true)}><Settings className="h-5 w-5 text-primary"/>{translateUI("지도 스타일 · 레이어")}</button>
        </div>
      </BottomSheet>
      <BottomSheet open={layersOpen} onOpenChange={setLayersOpen} title={translateUI("지도 스타일 · 레이어")}>
        <p className="mb-2 text-sm font-semibold">{translateUI("지도 스타일")}</p>
        <div className="mb-5 grid grid-cols-2 gap-2">{MAP_STYLES.map(v=><button key={v.value} type="button" aria-pressed={mapStyle===v.value} onClick={()=>chooseStyle(v.value)} className={`overflow-hidden rounded-xl border text-left ${mapStyle===v.value?"border-primary bg-primary/5":"border-border"}`}><span className="relative block h-14 overflow-hidden" style={{backgroundColor:v.color}} aria-hidden><span className="absolute left-1/3 top-0 h-full w-2 rotate-12 bg-white/50"/><span className="absolute inset-x-0 top-1/2 h-1.5 -rotate-12 bg-white/60"/></span><span className="block p-3 text-sm font-medium">{translateUI(v.label)}{mapStyle===v.value?" ✓":""}</span></button>)}</div>
        <div className="divide-y divide-border">
          <label className="flex min-h-14 items-center justify-between gap-4">
            <span>{translateUI("일정 동선")}</span>
            <Switch checked={showRoute} onCheckedChange={setShowRoute}/>
          </label>
          {translateUI(extensions?.layers?.map((layer) => (<label key={layer.key} className="flex min-h-14 items-center justify-between gap-4">
              <span>{translateUI(layer.label)}</span>
              <Switch checked={layer.visible} onCheckedChange={layer.onChange}/>
            </label>)))}
        </div>
        {layersOpen && <OfflineMapPanel />}
      </BottomSheet>
      {mountMarkerSheet && <MarkerSheet marker={inDirections ? null : selected} onClose={() => setSelectedId(null)} onDirections={(m) => {
            setSelectedId(null);
            setDirections({
                name: m.name,
                lat: m.lat,
                lng: m.lng,
                placeId: m.place_id,
            });
        }} actions={selected ? extensions?.markerSheetActions?.(selected) : null}>
        {translateUI(!inDirections && selected ? extensions?.markerSheetChildren?.(selected) : null)}
      </MarkerSheet>}
    </div>);
}
