"use client";
import { getClientLanguage } from "@/lib/i18n/client";
import { useTranslation } from "@/components/i18n/language-provider";
import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { AdvancedMarker, useMap, useMapsLibrary } from "@vis.gl/react-google-maps";
import { format } from "date-fns";
import { ko } from "date-fns/locale";
import { ArrowDownUp, Bus, Car, ChevronDown, ChevronRight, ExternalLink, Footprints, Loader2, LocateFixed, MapPin, Navigation, TrainFront, X } from "@/components/icons";
import { useLocationSharing } from "@/components/location/location-provider";
import { MapPolyline } from "@/components/map/polyline";
import { useTrip } from "@/components/trip/trip-provider";
import { BottomSheet } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { FareLabel } from "@/components/transport/fare-label";
import { Input, Segmented } from "@/components/ui/input";
import { fetchDirections, type DirectionsMode, type DirectionsRoute } from "@/hooks/use-route";
import { decodePolyline, formatDistance, formatDuration, mapLeftInset, type LatLng } from "@/lib/geo";
import { cn } from "@/lib/utils";
import { LiveTransitCard } from "@/components/transit/live-transit-card";
import { LiveNavigation } from "@/components/map/live-navigation";
import { requestCompass } from "@/hooks/use-live-position";
export type DirectionsTarget = {
    name: string;
    lat: number;
    lng: number;
    placeId?: string | null;
};
type Origin = {
    key: string;
    label: string;
    point: LatLng | null;
};
function useMyPosition() {
    const loc = useLocationSharing();
    const [pos, setPos] = useState<LatLng | null>(null);
    const [error, setError] = useState(false);
    useEffect(() => {
        if (loc?.myLocation) {
            setPos({ lat: loc.myLocation.lat, lng: loc.myLocation.lng });
            return;
        }
        if (!navigator.geolocation)
            return setError(true);
        navigator.geolocation.getCurrentPosition((p) => setPos({ lat: p.coords.latitude, lng: p.coords.longitude }), () => setError(true), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
    }, [loc?.myLocation]);
    return { pos, error };
}
const MODES: {
    value: DirectionsMode;
    label: string;
    icon: typeof TrainFront;
}[] = [
    { value: "TRANSIT", label: "대중교통", icon: TrainFront },
    { value: "WALK", label: "도보", icon: Footprints },
    { value: "DRIVE", label: "차량", icon: Car },
];
function googleUrl(origin: LatLng | null, t: DirectionsTarget, mode: DirectionsMode) {
    const params = new URLSearchParams({
        api: "1",
        destination: `${t.lat},${t.lng}`,
        travelmode: mode === "TRANSIT" ? "transit" : mode === "WALK" ? "walking" : "driving",
    });
    if (origin)
        params.set("origin", `${origin.lat},${origin.lng}`);
    if (t.placeId)
        params.set("destination_place_id", t.placeId);
    return `https://www.google.com/maps/dir/?${params.toString()}`;
}
const time = (iso: string | null) => (iso ? format(new Date(iso), "a h:mm", { locale: ko }) : null);
/** 도보가 이보다 오래 걸리면 현실적인 선택지가 아니라서 숨긴다 */
const MAX_WALK_SEC = 90 * 60;
/** 대기 시간을 뺀 실제 이동 시간 (첫 승차 ~ 도착). 출발까지 10분 넘게 기다려야 할 때만 나눠 보여 준다 */
function travelTimes(route: DirectionsRoute) {
    const dep = route.departureTime ? Date.parse(route.departureTime) : NaN;
    const arr = route.arrivalTime ? Date.parse(route.arrivalTime) : NaN;
    if (!Number.isFinite(dep) || !Number.isFinite(arr) || arr <= dep)
        return { rideSec: route.durationSec, waitSec: 0 };
    // 첫 승차 전 도보 시간만큼은 지금 출발해야 하므로 대기에서 뺀다
    const leadSec = route.steps.slice(0, Math.max(0, route.steps.findIndex((s) => s.transit))).reduce((a, s) => a + s.durationSec, 0);
    const waitSec = Math.max(0, Math.round((dep - Date.now()) / 1000) - leadSec);
    return waitSec > 10 * 60 ? { rideSec: Math.round((arr - dep) / 1000) + leadSec, waitSec } : { rideSec: route.durationSec, waitSec: 0 };
}
/** 번역된 역 이름 뒤에 붙은 영문 병기를 떼어 낸다 (예: "아오토 Aoto" → "아오토") */
function stopName(name: string | null) {
    if (!name)
        return "";
    return /[가-힣ぁ-んァ-ヶ一-龯]/.test(name) ? name.replace(/\s+[A-Za-zÀ-ž][A-Za-zÀ-ž0-9 .'&()-]*$/, "").trim() || name : name;
}
export function DirectionsPanel({ target, onClose }: {
    target: DirectionsTarget;
    onClose: () => void;
}) {
    const translateUI = useTranslation();
    const map = useMap();
    const { markers } = useTrip();
    const { pos, error: posError } = useMyPosition();
    const hotel = markers.find((m) => m.category === "hotel");
    const origins: Origin[] = [
        { key: "me", label: "내 위치", point: pos },
        ...markers.map(m => ({ key: m.id, label: m.name, point: { lat: m.lat, lng: m.lng } })),
    ];
    const [destination, setDestination] = useState(target);
    useEffect(() => setDestination(target), [target]);
    const [customOrigin, setCustomOrigin] = useState<DirectionsTarget | null>(null);
    const [picker, setPicker] = useState<"origin" | "destination" | null>(null);
    const [mapPicking, setMapPicking] = useState<"origin" | "destination" | null>(null);
    const [originKey, setOriginKey] = useState("me");
    if (customOrigin)
        origins.push({ key: "custom", label: customOrigin.name, point: customOrigin });
    const origin = origins.find((o) => o.key === originKey) ?? origins[0];
    const [mode, setMode] = useState<DirectionsMode>("TRANSIT");
    const [routes, setRoutes] = useState<Partial<Record<DirectionsMode, DirectionsRoute | null>>>({});
    const [loading, setLoading] = useState(false);
    const [routeErrors, setRouteErrors] = useState<Partial<Record<DirectionsMode, boolean>>>({});
    const [expanded, setExpanded] = useState(false);
    /** 실시간 길 안내 중 */
    const [navRoute, setNavRoute] = useState<DirectionsRoute | null>(null);
    // 내 위치를 못 얻으면 숙소를 출발지로
    useEffect(() => {
        if (posError && originKey === "me" && hotel)
            setOriginKey(hotel.id);
    }, [posError, originKey, hotel]);
    const from = origin?.point ?? null;
    const fromKey = from ? `${from.lat.toFixed(5)},${from.lng.toFixed(5)}` : null;
    useEffect(() => {
        if (!from)
            return;
        let alive = true;
        setLoading(true);
        setRoutes({});
        setRouteErrors({});
        Promise.all(MODES.map((m) => fetchDirections(from, destination, m.value)
            .then((r) => [m.value, r, false] as const)
            .catch(() => [m.value, null, true] as const))).then((entries) => {
            if (!alive)
                return;
            const next = Object.fromEntries(entries.map(([mode, route]) => [mode, route])) as Record<DirectionsMode, DirectionsRoute | null>;
            const errors = Object.fromEntries(entries.map(([mode, , error]) => [mode, error])) as Record<DirectionsMode, boolean>;
            setRoutes(next);
            setRouteErrors(errors);
            setLoading(false);
            // 대중교통이 없으면 가능한 수단으로 자동 전환
            if (!next.TRANSIT && !errors.TRANSIT)
                setMode(next.WALK && next.WALK.durationSec < 40 * 60 ? "WALK" : next.DRIVE ? "DRIVE" : "WALK");
            else if (mode === "WALK" && next.WALK && next.WALK.durationSec > MAX_WALK_SEC)
                setMode(next.TRANSIT ? "TRANSIT" : "DRIVE");
        });
        return () => {
            alive = false;
        };
    }, [fromKey, destination.lat, destination.lng]); // eslint-disable-line react-hooks/exhaustive-deps
    const route = routes[mode] ?? null;
    const full = useMemo(() => (route?.polyline ? decodePolyline(route.polyline) : []), [route]);
    const segments = useMemo(() => (route?.steps ?? [])
        .filter((s) => s.polyline)
        .map((s) => ({ path: decodePolyline(s.polyline!), transit: s.transit, mode: s.mode })), [route]);
    useEffect(() => {
        if (!map || full.length < 2)
            return;
        const b = new google.maps.LatLngBounds();
        full.forEach((p) => b.extend(p));
        map.fitBounds(b, { top: 170, bottom: 300, left: 40 + mapLeftInset(), right: 40 });
    }, [map, full]);
    const transitLegs = (route?.steps ?? []).filter((s) => s.transit);
    const choose = (point: DirectionsTarget) => { if (picker === "origin") {
        setCustomOrigin(point);
        setOriginKey("custom");
    }
    else
        setDestination(point); setPicker(null); };
    if (navRoute)
        return <LiveNavigation route={navRoute} mode={mode} destination={destination} onExit={() => setNavRoute(null)}/>;
    if (mapPicking)
        return <><div className="pointer-events-none fixed left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-full text-primary"><MapPin weight="fill" className="h-10 w-10"/></div><div className="fixed inset-x-3 bottom-nav-offset lg:left-[calc(var(--side-w)+0.75rem)] z-30 mx-auto max-w-lg space-y-3 rounded-2xl bg-white p-4 shadow-float"><p className="text-sm font-semibold">{translateUI("지도를 움직여 ")}{translateUI(mapPicking === "origin" ? "출발지" : "도착지")}{translateUI("를 골라 주세요")}</p><div className="flex gap-2"><Button variant="outline" onClick={() => setMapPicking(null)}>{translateUI("취소")}</Button><Button className="flex-1" onClick={() => { const center = map?.getCenter(); if (!center)
            return; const point = { name: "지도에서 선택한 지점", lat: center.lat(), lng: center.lng() }; if (mapPicking === "origin") {
            setCustomOrigin(point);
            setOriginKey("custom");
        }
        else
            setDestination(point); setMapPicking(null); }}>{translateUI("이 위치로 선택")}</Button></div></div></>;
    return (<>
      <EndpointPicker open={picker !== null} title={translateUI(picker === "origin" ? "출발지 선택" : "도착지 선택")} onClose={() => setPicker(null)} onSelect={choose} onMap={() => { setMapPicking(picker); setPicker(null); }} onCurrent={picker === "origin" ? () => { setOriginKey("me"); setPicker(null); } : undefined}/>
      {/* 지도 위 경로 */}
      {translateUI(full.length > 1 && (<>
          <MapPolyline path={full} color="#ffffff" weight={10} opacity={1} zIndex={20}/>
          <MapPolyline path={full} color={mode === "WALK" ? "#4F46E5" : mode === "DRIVE" ? "#3B82F6" : "#94A3B8"} weight={mode === "WALK" ? 5 : 6} zIndex={21} dashed={mode === "WALK"} flowing={mode === "WALK"}/>
          {translateUI(segments
                .filter((s) => s.transit)
                .map((s, i) => (<MapPolyline key={i} path={s.path} color={s.transit?.color ?? "#4F46E5"} weight={7} zIndex={22}/>)))}
        </>))}
      {translateUI(from && (<AdvancedMarker position={from} zIndex={30}>
          <span className="relative flex h-5 w-5 items-center justify-center">
            <span className="absolute inset-0 animate-pulse-ring rounded-full bg-primary"/>
            <span className="h-4 w-4 rounded-full border-[3px] border-white bg-primary shadow-md"/>
          </span>
        </AdvancedMarker>))}
      <AdvancedMarker position={destination} zIndex={31}>
        <div className="flex flex-col items-center">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-accent text-white shadow-[0_8px_20px_-6px_rgba(255,107,74,0.8)] ring-[3px] ring-white">
            <MapPin weight="fill" className="h-5 w-5"/>
          </span>
          <span className="-mt-1 h-2 w-2 rotate-45 bg-accent"/>
        </div>
      </AdvancedMarker>

      {/* 상단 출발/도착 카드 */}
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.14 }} className="fixed inset-x-0 lg:left-[var(--side-w)] top-0 z-30 mx-auto max-w-lg px-3 pt-map-top">
        <div className="mt-2 rounded-3xl bg-white p-3 shadow-float ring-1 ring-black/5">
          <div className="flex items-center gap-2">
            <div className="flex flex-col items-center gap-1 px-1">
              <span className="h-2.5 w-2.5 rounded-full border-2 border-primary"/>
              <span className="h-4 w-0.5 rounded bg-border"/>
              <span className="h-2.5 w-2.5 rounded-full bg-accent"/>
            </div>
            <div className="min-w-0 flex-1">
              <button type="button" className="flex min-h-10 w-full items-center gap-2 truncate border-b border-border px-1 text-left text-sm font-semibold" onClick={() => setPicker("origin")}><span className="shrink-0 text-xs text-ink-muted">{translateUI("출발")}</span><span className="truncate">{translateUI(origin.label)}</span><span className="ml-auto shrink-0 text-xs text-primary">{translateUI("변경")}</span></button>
              <button type="button" className="flex min-h-10 w-full items-center gap-2 px-1 text-left text-sm font-semibold" onClick={() => setPicker("destination")}><span className="shrink-0 text-xs text-ink-muted">{translateUI("도착")}</span><span className="truncate">{translateUI(destination.name)}</span><span className="ml-auto shrink-0 text-xs text-primary">{translateUI("변경")}</span></button>
            </div>
            <div className="flex flex-col gap-1">
              <button type="button" aria-label={translateUI("길찾기 닫기")} onClick={onClose} className="flex h-9 w-9 items-center justify-center rounded-full bg-fill text-ink-muted">
                <X className="h-4 w-4"/>
              </button>
              {translateUI(from != null && (<button type="button" aria-label={translateUI("출발지와 도착지 맞바꾸기")} onClick={() => { if (!from)
            return; setCustomOrigin(destination); setOriginKey("custom"); setDestination({ name: origin.label, ...from }); }} className="flex h-9 w-9 items-center justify-center rounded-full bg-fill text-ink-muted">
                  <ArrowDownUp className="h-4 w-4"/>
                </button>))}
            </div>
          </div>
          <Segmented className="mt-2.5" size="sm" value={mode} onChange={setMode} options={MODES.filter((m) => m.value !== "WALK" || mode === "WALK" || !routes.WALK || routes.WALK.durationSec <= MAX_WALK_SEC).map((m) => ({
            value: m.value,
            label: (<>
                  <m.icon weight={mode === m.value ? "fill" : "regular"}/>
                  {translateUI(routes[m.value] ? formatDuration(travelTimes(routes[m.value]!).rideSec) : m.label)}
                </>),
        }))}/>
        </div>
      </motion.div>

      {/* 하단 경로 요약 · 단계 */}
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.14 }} className="fixed inset-x-0 lg:left-[var(--side-w)] bottom-nav-offset z-30 mx-auto max-w-lg px-3">
        <div className="overflow-hidden rounded-3xl bg-white shadow-float ring-1 ring-black/5">
          <button type="button" onClick={() => setExpanded((e) => !e)} className="flex w-full items-center gap-3 px-4 py-3.5 text-left">
            {translateUI(loading || !from ? (<span className="flex flex-1 items-center gap-2 text-sm font-semibold text-ink-muted">
                <Loader2 className="h-4 w-4 animate-spin"/>
                {translateUI(from ? "경로를 찾고 있어요" : posError ? "위치 권한이 필요해요" : "현재 위치를 확인하는 중")}
              </span>) : route ? (() => {
                const { rideSec, waitSec } = travelTimes(route);
                // 같은 노선이 연달아 나오면 하나로 묶는다
                const chain = transitLegs.filter((leg, i) => i === 0 || leg.transit?.line !== transitLegs[i - 1].transit?.line);
                return (<div className="min-w-0 flex-1">
                <p className="flex items-baseline gap-2">
                  <span className="text-[24px] font-extrabold tracking-tight tabular">{translateUI(formatDuration(rideSec))}</span>
                  <span className="text-[13px] font-semibold text-ink-muted">{translateUI(formatDistance(route.distanceM))}</span>
                  <span className="ml-auto shrink-0 text-[13px] font-bold text-primary"><FareLabel fare={route.fareEstimate ?? (route.fare ? { ...route.fare, source: "api" } : undefined)}/></span>
                </p>
                <p className="truncate text-[13px] font-medium text-ink-muted">
                  {translateUI([
                route.departureTime ? `${time(route.departureTime)} 출발` : null,
                route.arrivalTime ? `${time(route.arrivalTime)} 도착` : `${format(new Date(Date.now() + route.durationSec * 1000), "a h:mm", { locale: ko })} 도착 예정`,
                transitLegs.length > 1 ? `환승 ${transitLegs.length - 1}회` : null,
            ]
                .filter(Boolean)
                .join(" · "))}
                </p>
                {waitSec > 0 && <p className="mt-1.5 inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-[11.5px] font-semibold text-amber-700 ring-1 ring-amber-200/70">{translateUI(`첫 차까지 ${formatDuration(waitSec)} 기다려야 해요`)}</p>}
                {chain.length > 0 && (<div className="mt-2 flex flex-wrap items-center gap-1">
                    {chain.map((s, i) => (<span key={i} className="inline-flex items-center gap-1">
                        {i > 0 && <ChevronRight className="h-3 w-3 text-ink-subtle"/>}
                        <span className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-extrabold" style={{ backgroundColor: s.transit?.color ?? "#4F46E5", color: s.transit?.textColor ?? "#fff" }}>
                          {s.transit?.vehicle === "BUS" ? <Bus weight="fill" className="h-3 w-3"/> : <TrainFront weight="fill" className="h-3 w-3"/>}
                          {translateUI(s.transit?.line)}
                        </span>
                      </span>))}
                  </div>)}
              </div>);
            })() : (<span className="flex-1 text-sm font-semibold text-ink-muted">{translateUI(routeErrors[mode] ? "경로 서비스를 불러오지 못했어요. 다시 시도해 주세요." : mode === "TRANSIT" ? "지금은 운행 중인 대중교통 경로가 없어요." : "경로를 찾지 못했어요.")}</span>))}
            <ChevronDown className={cn("h-5 w-5 shrink-0 text-ink-subtle transition-transform", expanded && "rotate-180")}/>
          </button>
          {translateUI(route && !loading && originKey === "me" && (<div className="px-4 pb-3.5">
              <button type="button" onClick={() => {
                    // iPhone 나침반 권한은 누른 그 순간에만 물을 수 있다
                    void requestCompass();
                    setExpanded(false);
                    setNavRoute(route);
                }} className="press flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[#1A73E8] text-[15px] font-bold text-white shadow-[0_10px_24px_-12px_rgba(26,115,232,0.9)]">
                <Navigation weight="fill" className="h-5 w-5"/>{translateUI("안내 시작")}</button>
            </div>))}

          {translateUI(expanded && route && (<ol className="max-h-[42dvh] overflow-y-auto border-t border-border/70 px-4 py-3">
              {translateUI(route.steps.map((s, i) => (<li key={i} className="relative flex gap-3 pb-4 last:pb-1">
                  <div className="flex w-7 flex-col items-center">
                    <span className="flex h-7 w-7 items-center justify-center rounded-full text-white" style={{ backgroundColor: s.transit?.color ?? (s.mode === "WALK" ? "#94A3B8" : "#3B82F6") }}>
                      {translateUI(s.transit ? (s.transit.vehicle === "BUS" ? (<Bus weight="fill" className="h-4 w-4"/>) : (<TrainFront weight="fill" className="h-4 w-4"/>)) : s.mode === "WALK" ? (<Footprints weight="fill" className="h-4 w-4"/>) : (<Car weight="fill" className="h-4 w-4"/>))}
                    </span>
                    {translateUI(i < route.steps.length - 1 && <span className="mt-1 w-[3px] flex-1 rounded-full" style={{ backgroundColor: s.transit?.color ?? "#E2E8F0" }}/>)}
                  </div>
                  <div className="relative min-w-0 flex-1 pt-0.5">
                    {s.mode !== "WALK" && <p className="float-right ml-2 mt-0.5 text-[11px] font-medium text-ink-subtle"><FareLabel fare={s.fare}/></p>}
                    {translateUI(s.transit ? (<>
                        <p className="text-[14px] font-bold">
                          {translateUI(stopName(s.transit.departureStop))}{translateUI(" 승차")}{translateUI(s.transit.departureTime && <span className="ml-1.5 font-semibold text-primary">{translateUI(time(s.transit.departureTime))}</span>)}
                        </p>
                        <p className="mt-0.5 text-[12.5px] text-ink-muted">
                          <span className="font-bold" style={{ color: s.transit.color ?? undefined }}>
                            {translateUI(s.transit.line)}
                          </span>
                          {translateUI(s.transit.headsign && ` · ${s.transit.headsign} 방면`)}
                          {translateUI(s.transit.stopCount != null && ` · ${s.transit.stopCount}정거장`)} · {translateUI(formatDuration(s.durationSec))}
                        </p>
                        <p className="mt-1 text-[13px] font-semibold">{translateUI(stopName(s.transit.arrivalStop))}{translateUI(" 하차")}</p>
                        {s.transit.departureLocation && (
                          <LiveTransitCard
                            className="mt-2"
                            lat={s.transit.departureLocation.lat}
                            lng={s.transit.departureLocation.lng}
                            mode={s.transit.vehicle === "BUS" ? "bus" : "rail"}
                            line={s.transit.line}
                          />
                        )}
                      </>) : (<>
                        <p className="text-[14px] font-bold">{translateUI(s.mode === "WALK" ? "걷기" : "이동")} {translateUI(formatDuration(s.durationSec))}</p>
                        <p className="mt-0.5 text-[12.5px] text-ink-muted">
                          {translateUI(formatDistance(s.distanceM))}
                          {translateUI(s.instruction && ` · ${s.instruction}`)}
                        </p>
                      </>))}
                  </div>
                </li>)))}
              <li><p className="mb-3 text-xs leading-relaxed text-ink-muted">{translateUI("추정 금액은 거리 기반 참고 범위예요. 실제 운임·환승 할인·패스는 반영되지 않아요. 차량 금액은 택시 기준이며 통행료는 별도예요.")}</p>
                <a href={googleUrl(from, destination, mode)} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-[13px] font-semibold text-ink-muted">
                  <ExternalLink className="h-4 w-4"/>{translateUI("Google 지도 앱에서 열기")}</a>
                {route.source === "transitous" && <p className="mt-2 text-[10px] text-ink-subtle"><a href="https://transitous.org/sources/" target="_blank" rel="noreferrer">Transitous · © OpenStreetMap</a></p>}
              </li>
            </ol>))}
        </div>
      </motion.div>
    </>);
}
function EndpointPicker({ open, title, onClose, onSelect, onMap, onCurrent }: {
    open: boolean;
    title: string;
    onClose: () => void;
    onSelect: (p: DirectionsTarget) => void;
    onMap: () => void;
    onCurrent?: () => void;
}) {
    const translateUI = useTranslation();
    const { markers } = useTrip();
    const places = useMapsLibrary("places");
    const [query, setQuery] = useState("");
    const [results, setResults] = useState<DirectionsTarget[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const version = useRef(0);
    useEffect(() => { version.current++; setResults([]); setQuery(""); setBusy(false); setError(null); }, [open]);
    const search = async () => { if (!places || !query.trim())
        return; const id = ++version.current; setBusy(true); setError(null); try {
        const { places: found } = await places.Place.searchByText({ textQuery: query, fields: ["id", "displayName", "formattedAddress", "location"], language: getClientLanguage(), maxResultCount: 6 });
        if (id !== version.current)
            return;
        setResults(found.filter(p => p.location).map(p => ({ name: p.displayName ?? p.formattedAddress ?? query, lat: p.location!.lat(), lng: p.location!.lng(), placeId: p.id })));
        if (!found.length)
            setError("검색 결과가 없어요. 다른 이름으로 찾아보세요.");
    }
    catch {
        if (id === version.current)
            setError("장소를 찾지 못했어요. 다시 검색해 주세요.");
    }
    finally {
        if (id === version.current)
            setBusy(false);
    } };
    return <BottomSheet open={open} onOpenChange={v => { if (!v)
        onClose(); }} title={translateUI(title)}><div className="space-y-3"><form className="flex gap-2" onSubmit={e => { e.preventDefault(); search(); }}><Input aria-label={translateUI("출발지 또는 도착지 검색")} placeholder={translateUI("장소 · 주소 검색")} value={query} onChange={e => setQuery(e.target.value)}/><Button disabled={busy || !query.trim()}>{translateUI(busy ? "검색 중…" : "검색")}</Button></form>{translateUI(error && <p role="alert" className="text-sm text-danger">{translateUI(error)}</p>)}<div className="flex flex-wrap gap-2">{translateUI(onCurrent && <Button variant="soft" onClick={onCurrent}><LocateFixed />{translateUI("내 위치")}</Button>)}<Button variant="soft" onClick={onMap}><MapPin />{translateUI("지도에서 선택")}</Button></div>{translateUI(results.map((r, i) => <button type="button" key={r.placeId ?? i} onClick={() => onSelect(r)} className="block min-h-12 w-full border-b border-border py-3 text-left text-sm font-semibold">{translateUI(r.name)}</button>))}<h3 className="pt-2 text-xs font-semibold text-ink-muted">{translateUI("저장한 장소")}</h3>{translateUI(markers.filter(m => !query || m.name.includes(query)).map(m => <button type="button" key={m.id} className="block min-h-12 w-full border-b border-border py-3 text-left text-sm" onClick={() => onSelect({ name: m.name, lat: m.lat, lng: m.lng, placeId: m.place_id })}>{translateUI(m.name)}</button>))}</div></BottomSheet>;
}
