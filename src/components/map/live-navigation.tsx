"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AdvancedMarker, useMap } from "@vis.gl/react-google-maps";
import { format } from "date-fns";
import { ko } from "date-fns/locale";
import { Bus, Car, ChevronDown, ChevronRight, Flag, Footprints, Loader2, LocateFixed, MapPin, TrainFront } from "@/components/icons";
import { useTranslation } from "@/components/i18n/language-provider";
import { MapPolyline } from "@/components/map/polyline";
import { LiveTransitCard } from "@/components/transit/live-transit-card";
import { fetchDirections, type DirectionsMode, type DirectionsRoute } from "@/hooks/use-route";
import { useLivePosition, useWakeLock } from "@/hooks/use-live-position";
import { formatDistance, formatDuration, type LatLng } from "@/lib/geo";
import { arrivedAt, buildNavRoute, navProgress, snapToRoute, subPath, type NavRoute } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import type { DirectionsStep } from "@/lib/server/directions";

type Target = LatLng & { name: string };

const clock = (ms: number) => format(new Date(ms), "a h:mm", { locale: ko });
const stepColor = (s: DirectionsStep) => s.transit?.color ?? (s.mode === "WALK" ? "#4F46E5" : "#3B82F6");
function StepIcon({ step, className }: { step: DirectionsStep; className?: string }) {
    if (step.transit)
        return step.transit.vehicle === "BUS" ? <Bus weight="fill" className={className}/> : <TrainFront weight="fill" className={className}/>;
    return step.mode === "WALK" ? <Footprints weight="fill" className={className}/> : <Car weight="fill" className={className}/>;
}
/** 번역된 역 이름 뒤에 붙은 영문 병기를 떼어 낸다 */
function stopName(name: string | null) {
    if (!name)
        return "";
    return /[가-힣ぁ-んァ-ヶ一-龯]/.test(name) ? name.replace(/\s+[A-Za-zÀ-ž][A-Za-zÀ-ž0-9 .'&()-]*$/, "").trim() || name : name;
}

/** 구글 지도처럼 내 위치를 따라가며 지금 할 일을 알려 주는 실시간 길 안내 */
export function LiveNavigation({ route: initial, mode, destination, onExit }: {
    route: DirectionsRoute;
    mode: DirectionsMode;
    destination: Target;
    onExit: () => void;
}) {
    const translateUI = useTranslation();
    const map = useMap();
    const [route, setRoute] = useState(initial);
    const nav = useMemo<NavRoute | null>(() => buildNavRoute(route), [route]);
    const { pos, error, heading } = useLivePosition(true);
    useWakeLock(true);
    const [following, setFollowing] = useState(true);
    const [listOpen, setListOpen] = useState(false);
    const [rerouting, setRerouting] = useState(false);
    const [arrived, setArrived] = useState(false);
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), 15000);
        return () => clearInterval(t);
    }, []);

    // 경로 위 진행 위치
    const hint = useRef<number | null>(null);
    const snap = useMemo(() => {
        if (!nav || !pos)
            return null;
        return snapToRoute(nav, pos, hint.current);
    }, [nav, pos]);
    useEffect(() => {
        hint.current = snap ? snap.along : null;
    }, [snap]);
    const progress = nav && snap ? navProgress(nav, snap.along, now) : null;
    const current = progress && nav ? nav.steps[progress.stepIndex] : null;
    const next = progress && nav ? nav.steps[progress.stepIndex + 1] ?? null : null;

    // 도착
    useEffect(() => {
        if (pos && !arrived && arrivedAt(pos, destination, nav, snap?.along ?? null)) {
            setArrived(true);
            navigator.vibrate?.([120, 80, 120]);
        }
    }, [pos, destination, nav, snap, arrived]);

    // 단계가 바뀌면 짧게 진동해서 화면을 안 봐도 알 수 있게
    const lastStep = useRef<number | null>(null);
    useEffect(() => {
        if (progress == null)
            return;
        if (lastStep.current != null && lastStep.current !== progress.stepIndex)
            navigator.vibrate?.(180);
        lastStep.current = progress.stepIndex;
    }, [progress?.stepIndex]); // eslint-disable-line react-hooks/exhaustive-deps

    // 길을 벗어나면 지금 위치에서 경로를 다시 찾는다 (걷거나 운전 중일 때만)
    const offCount = useRef(0);
    const lastReroute = useRef(0);
    useEffect(() => {
        if (!pos || !snap || !current || arrived || rerouting)
            return;
        const limit = Math.max(45, Math.min(pos.accuracy, 120));
        if (current.step.mode === "TRANSIT" || snap.off < limit) {
            offCount.current = 0;
            return;
        }
        offCount.current += 1;
        if (offCount.current < 3 || Date.now() - lastReroute.current < 20000)
            return;
        offCount.current = 0;
        lastReroute.current = Date.now();
        setRerouting(true);
        fetchDirections({ lat: pos.lat, lng: pos.lng }, destination, mode, undefined, { fresh: true })
            .then((r) => {
                if (r) {
                    hint.current = null;
                    setRoute(r);
                }
            })
            .catch(() => undefined)
            .finally(() => setRerouting(false));
    }, [pos, snap, current, arrived, rerouting, destination, mode]);

    // 카메라: 처음엔 확대해서 내 위치로, 손으로 지도를 움직이면 따라가기를 멈춘다
    useEffect(() => {
        if (!map)
            return;
        const l = map.addListener("dragstart", () => setFollowing(false));
        return () => l.remove();
    }, [map]);
    const banner = useRef<HTMLDivElement>(null);
    const sheet = useRef<HTMLDivElement>(null);
    const zoomed = useRef(false);
    useEffect(() => {
        if (!map || !pos || !following)
            return;
        if (!zoomed.current || (map.getZoom() ?? 0) < 15) {
            map.setZoom(17);
            zoomed.current = true;
        }
        // 위 안내판과 아래 패널 사이 가운데에 내 위치가 오도록 중심을 옮긴다
        const h = map.getDiv().clientHeight;
        const top = banner.current?.getBoundingClientRect().bottom ?? 0;
        const bottom = sheet.current?.getBoundingClientRect().top ?? h;
        const shiftPx = h / 2 - (top + bottom) / 2;
        const zoom = map.getZoom() ?? 17;
        const mpp = (156543.03392 * Math.cos((pos.lat * Math.PI) / 180)) / 2 ** zoom;
        map.panTo({ lat: pos.lat - (shiftPx * mpp) / 111320, lng: pos.lng });
    }, [map, pos, following]);

    const shown = snap && snap.off < 30 ? snap.point : pos;
    const passed = useMemo(() => (nav && snap ? subPath(nav, 0, snap.along) : []), [nav, snap]);
    const ahead = useMemo(() => {
        if (!nav)
            return [];
        const from = snap?.along ?? 0;
        return nav.steps
            .filter((s) => s.end > from)
            .map((s) => ({ step: s.step, path: subPath(nav, Math.max(s.start, from), s.end) }))
            .filter((s) => s.path.length > 1);
    }, [nav, snap]);

    // 안내판 문구
    const guide = (() => {
        if (arrived)
            return { icon: <Flag weight="fill" className="h-7 w-7"/>, title: translateUI("목적지에 도착했어요"), sub: translateUI(destination.name), color: "#0F9D58" };
        if (error === "denied")
            return { icon: <LocateFixed className="h-7 w-7"/>, title: translateUI("위치 권한이 필요해요"), sub: translateUI("설정에서 이 사이트의 위치 접근을 허용해 주세요."), color: "#B91C1C" };
        if (!pos || !current || !progress)
            return { icon: <Loader2 className="h-7 w-7 animate-spin"/>, title: translateUI("현재 위치를 확인하는 중"), sub: translateUI(destination.name), color: "#1A73E8" };
        if (rerouting)
            return { icon: <Loader2 className="h-7 w-7 animate-spin"/>, title: translateUI("경로를 다시 찾고 있어요"), sub: translateUI("경로를 벗어났어요"), color: "#1A73E8" };
        const s = current.step;
        const t = s.transit;
        if (t) {
            const dep = t.departureTime ? Date.parse(t.departureTime) : NaN;
            const boarded = progress.stepFraction > 0.08 || (Number.isFinite(dep) && now > dep + 60000 && (snap?.along ?? 0) - current.start > 60);
            if (!boarded) {
                const wait = Number.isFinite(dep) ? Math.round((dep - now) / 60000) : null;
                return {
                    icon: <StepIcon step={s} className="h-7 w-7"/>,
                    title: translateUI(`${stopName(t.departureStop)}에서 ${t.line} 승차`),
                    sub: translateUI([t.headsign ? `${t.headsign} 방면` : null, Number.isFinite(dep) ? `${clock(dep)} 출발` : null, wait != null && wait > 0 ? `${wait}분 후` : wait != null ? "곧 도착" : null].filter(Boolean).join(" · ")),
                    color: t.color ?? "#1A73E8",
                    textColor: t.textColor ?? undefined,
                };
            }
            const left = t.stopCount != null ? Math.max(1, Math.ceil(t.stopCount * (1 - progress.stepFraction))) : null;
            return {
                icon: <StepIcon step={s} className="h-7 w-7"/>,
                title: translateUI(left === 1 ? "다음 정거장에서 내리세요" : `${stopName(t.arrivalStop)}에서 하차`),
                sub: translateUI([left != null && left > 1 ? `${left}정거장 남음` : stopName(t.arrivalStop), `약 ${formatDuration(s.durationSec * (1 - progress.stepFraction))}`].join(" · ")),
                color: t.color ?? "#1A73E8",
                textColor: t.textColor ?? undefined,
            };
        }
        const toward = next?.step.transit ? `${stopName(next.step.transit.departureStop)}까지 걷기` : !next ? `${destination.name}까지 ${s.mode === "WALK" ? "걷기" : "이동"}` : null;
        return {
            icon: <StepIcon step={s} className="h-7 w-7"/>,
            title: translateUI(s.instruction || toward || (s.mode === "WALK" ? "걷기" : "이동")),
            sub: translateUI([formatDistance(progress.stepLeftM), s.instruction && toward ? toward : null].filter(Boolean).join(" · ")),
            color: "#1A73E8",
        };
    })();
    const nextLine = !arrived && next ? (next.step.transit ? `다음: ${stopName(next.step.transit.departureStop)}에서 ${next.step.transit.line} 승차` : next.step.instruction ? `다음: ${next.step.instruction}` : null) : null;
    const transitLegs = route.steps.filter((s) => s.transit);
    const chain = transitLegs.filter((leg, i) => i === 0 || leg.transit?.line !== transitLegs[i - 1].transit?.line);
    const boardingStep = current?.step.transit?.departureLocation && progress && progress.stepFraction < 0.08 ? current.step : null;

    return (<>
      {translateUI(passed.length > 1 && <MapPolyline path={passed} color="#9AA0A6" weight={6} opacity={0.9} zIndex={20}/>)}
      {translateUI(ahead.map((s, i) => (<MapPolyline key={`b${i}`} path={s.path} color="#ffffff" weight={10} opacity={1} zIndex={21}/>)))}
      {translateUI(ahead.map((s, i) => (<MapPolyline key={`c${i}`} path={s.path} color={stepColor(s.step)} weight={s.step.mode === "WALK" ? 5 : 7} zIndex={22} dashed={s.step.mode === "WALK"}/>)))}
      <AdvancedMarker position={destination} zIndex={31}>
        <div className="flex flex-col items-center">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-accent text-white shadow-[0_8px_20px_-6px_rgba(255,107,74,0.8)] ring-[3px] ring-white">
            <MapPin weight="fill" className="h-5 w-5"/>
          </span>
          <span className="-mt-1 h-2 w-2 rotate-45 bg-accent"/>
        </div>
      </AdvancedMarker>
      {shown && (<AdvancedMarker position={shown} zIndex={40}>
          <span className="relative flex h-16 w-16 items-center justify-center" style={{ transform: "translateY(50%)" }}>
            {heading != null && (<span aria-hidden className="absolute inset-0 rounded-full" style={{ transform: `rotate(${heading}deg)`, background: "conic-gradient(from -40deg, transparent 0deg, rgba(26,115,232,0.45) 40deg, transparent 80deg, transparent 360deg)", WebkitMaskImage: "radial-gradient(circle, #000 30%, transparent 70%)", maskImage: "radial-gradient(circle, #000 30%, transparent 70%)" }}/>)}
            <span className="absolute h-10 w-10 animate-pulse-ring rounded-full bg-[#1A73E8]/30"/>
            <span className="relative h-[18px] w-[18px] rounded-full border-[3px] border-white bg-[#1A73E8] shadow-[0_2px_6px_rgba(0,0,0,0.35)]"/>
          </span>
        </AdvancedMarker>)}

      {/* 위: 지금 할 일 */}
      <motion.div initial={{ y: -20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} className="pointer-events-none fixed inset-x-0 top-0 z-30 mx-auto max-w-lg px-3 pt-map-top lg:left-[var(--side-w)]">
        <div ref={banner} className="pointer-events-auto mt-2 overflow-hidden rounded-3xl shadow-float" style={{ backgroundColor: guide.color, color: guide.textColor ?? "#fff" }}>
          <div className="flex items-center gap-3 px-4 py-3.5" role="status" aria-live="polite">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white/20">{guide.icon}</span>
            <div className="min-w-0 flex-1">
              <p className="line-clamp-2 text-[18px] font-extrabold leading-snug tracking-tight">{guide.title}</p>
              {guide.sub && <p className="mt-0.5 truncate text-[13px] font-semibold opacity-85">{guide.sub}</p>}
            </div>
          </div>
          {nextLine && (<p className="truncate bg-black/15 px-4 py-1.5 text-[12.5px] font-semibold">{translateUI(nextLine)}</p>)}
        </div>
      </motion.div>

      {/* 아래: 남은 시간 · 도착 시각 · 종료 */}
      <motion.div initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} className="fixed inset-x-0 bottom-nav-offset z-30 mx-auto max-w-lg px-3 lg:left-[var(--side-w)]">
        {/* 내 위치로 다시 따라가기 */}
        <div className="pointer-events-none absolute inset-x-0 -top-14 flex justify-center">
          <AnimatePresence>
            {!following && pos && (<motion.button key="recenter" type="button" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9 }} onClick={() => {
                    zoomed.current = false;
                    setFollowing(true);
                }} className="press pointer-events-auto flex h-11 items-center gap-1.5 rounded-full bg-white px-4 text-[14px] font-bold text-[#1A73E8] shadow-float ring-1 ring-black/5">
                <LocateFixed className="h-[18px] w-[18px]"/>{translateUI("다시 중심으로")}</motion.button>)}
          </AnimatePresence>
        </div>
        <div ref={sheet} className="overflow-hidden rounded-3xl bg-white shadow-float ring-1 ring-black/5">
          <div className="flex items-center gap-3 px-4 pb-3 pt-3.5">
            <div className="min-w-0 flex-1">
              {progress && !arrived ? (<>
                  <p className="flex items-baseline gap-2">
                    <span className="text-[26px] font-extrabold tracking-tight text-[#0F9D58] tabular">{translateUI(formatDuration(progress.leftSec))}</span>
                    <span className="text-[13px] font-semibold text-ink-muted">{translateUI(formatDistance(progress.leftM))}</span>
                  </p>
                  <p className="text-[13px] font-semibold text-ink-muted">{translateUI(`${clock(progress.arrival)} 도착`)}</p>
                </>) : (<p className="py-1.5 text-[15px] font-bold">{translateUI(arrived ? "안내를 마칠까요?" : "실시간 길 안내")}</p>)}
            </div>
            <button type="button" onClick={onExit} className={cn("press h-11 shrink-0 rounded-full px-6 text-[15px] font-bold text-white", arrived ? "bg-[#0F9D58]" : "bg-[#D93025]")}>
              {translateUI(arrived ? "완료" : "종료")}
            </button>
          </div>
          {chain.length > 0 && (<div className="flex flex-wrap items-center gap-1 px-4 pb-3">
              {chain.map((s, i) => (<span key={i} className="inline-flex items-center gap-1">
                  {i > 0 && <ChevronRight className="h-3 w-3 text-ink-subtle"/>}
                  <span className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-extrabold" style={{ backgroundColor: s.transit?.color ?? "#4F46E5", color: s.transit?.textColor ?? "#fff" }}>
                    <StepIcon step={s} className="h-3 w-3"/>
                    {translateUI(s.transit?.line)}
                  </span>
                </span>))}
            </div>)}
          {boardingStep?.transit?.departureLocation && (<div className="px-4 pb-3">
              <LiveTransitCard lat={boardingStep.transit.departureLocation.lat} lng={boardingStep.transit.departureLocation.lng} mode={boardingStep.transit.vehicle === "BUS" ? "bus" : "rail"} line={boardingStep.transit.line}/>
            </div>)}
          <button type="button" onClick={() => setListOpen((v) => !v)} aria-expanded={listOpen} className="flex w-full items-center justify-between border-t border-border/70 px-4 py-2.5 text-[13px] font-semibold text-ink-muted">
            {translateUI(listOpen ? "단계 접기" : "전체 단계 보기")}
            <ChevronDown className={cn("h-4 w-4 transition-transform", listOpen && "rotate-180")}/>
          </button>
          {listOpen && nav && (<ol className="max-h-[36dvh] overflow-y-auto px-4 pb-3">
              {nav.steps.map(({ step: s }, i) => {
                const done = progress ? i < progress.stepIndex : false;
                const now_ = progress?.stepIndex === i;
                return (<li key={i} className={cn("flex items-start gap-3 rounded-xl px-2 py-2", now_ && "bg-[#1A73E8]/[0.08]", done && "opacity-45")}>
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white" style={{ backgroundColor: s.transit?.color ?? (s.mode === "WALK" ? "#94A3B8" : "#3B82F6") }}>
                      <StepIcon step={s} className="h-4 w-4"/>
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[14px] font-bold">
                        {translateUI(s.transit ? `${stopName(s.transit.departureStop)} 승차 → ${stopName(s.transit.arrivalStop)} 하차` : s.instruction || (s.mode === "WALK" ? "걷기" : "이동"))}
                      </p>
                      <p className="text-[12.5px] text-ink-muted">
                        {translateUI([s.transit?.line, s.transit?.stopCount != null ? `${s.transit.stopCount}정거장` : null, formatDuration(s.durationSec), s.transit ? null : formatDistance(s.distanceM)].filter(Boolean).join(" · "))}
                      </p>
                    </div>
                    {now_ && <span className="mt-1 shrink-0 rounded-full bg-[#1A73E8] px-2 py-0.5 text-[11px] font-bold text-white">{translateUI("지금")}</span>}
                  </li>);
            })}
            </ol>)}
        </div>
      </motion.div>
    </>);
}
