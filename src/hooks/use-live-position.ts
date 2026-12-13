"use client";
import { useEffect, useRef, useState } from "react";
import type { LatLng } from "@/lib/geo";

export type LivePosition = LatLng & { accuracy: number; speed: number | null; course: number | null; at: number };

type OrientationEventWithCompass = DeviceOrientationEvent & { webkitCompassHeading?: number };
type OrientationCtor = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<"granted" | "denied"> };

/** iPhone은 나침반을 쓰려면 버튼을 누른 그 순간에 권한을 물어야 한다 */
export async function requestCompass() {
    try {
        const ctor = (typeof DeviceOrientationEvent !== "undefined" ? DeviceOrientationEvent : null) as OrientationCtor | null;
        if (ctor?.requestPermission)
            return (await ctor.requestPermission()) === "granted";
    }
    catch {
        return false;
    }
    return true;
}

/** 길 안내 중 계속 갱신되는 내 위치와 바라보는 방향 */
export function useLivePosition(active: boolean) {
    const [pos, setPos] = useState<LivePosition | null>(null);
    const [error, setError] = useState<"denied" | "unavailable" | null>(null);
    const [heading, setHeading] = useState<number | null>(null);
    const compass = useRef<number | null>(null);
    useEffect(() => {
        if (!active)
            return;
        if (!navigator.geolocation) {
            setError("unavailable");
            return;
        }
        setError(null);
        const id = navigator.geolocation.watchPosition((p) => {
            setError(null);
            setPos({
                lat: p.coords.latitude,
                lng: p.coords.longitude,
                accuracy: p.coords.accuracy,
                speed: p.coords.speed,
                course: p.coords.heading != null && !Number.isNaN(p.coords.heading) ? p.coords.heading : null,
                at: p.timestamp,
            });
        }, (e) => setError(e.code === e.PERMISSION_DENIED ? "denied" : "unavailable"), { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
        return () => navigator.geolocation.clearWatch(id);
    }, [active]);
    useEffect(() => {
        if (!active)
            return;
        let frame = 0;
        const push = (deg: number) => {
            compass.current = deg;
            if (frame)
                return;
            // 나침반은 초당 수십 번 오므로 화면 갱신에 맞춰 한 번만 반영한다
            frame = requestAnimationFrame(() => {
                frame = 0;
                setHeading((prev) => (prev == null || Math.abs(((compass.current! - prev + 540) % 360) - 180) > 3 ? compass.current : prev));
            });
        };
        const onIos = (e: Event) => {
            const h = (e as OrientationEventWithCompass).webkitCompassHeading;
            if (typeof h === "number" && !Number.isNaN(h))
                push(h);
        };
        const onAbsolute = (e: Event) => {
            const o = e as DeviceOrientationEvent;
            if (o.absolute && o.alpha != null)
                push((360 - o.alpha + 360) % 360);
        };
        window.addEventListener("deviceorientation", onIos);
        window.addEventListener("deviceorientationabsolute", onAbsolute);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener("deviceorientation", onIos);
            window.removeEventListener("deviceorientationabsolute", onAbsolute);
        };
    }, [active]);
    // 걸을 땐 나침반, 빠르게 움직이면 GPS 진행 방향이 더 정확하다
    const moving = pos?.course != null && (pos.speed ?? 0) > 2.5;
    return { pos, error, heading: moving ? pos!.course : heading ?? pos?.course ?? null };
}

/** 안내 중엔 화면이 꺼지지 않게 한다 (다른 앱에 다녀오면 다시 잡는다) */
export function useWakeLock(active: boolean) {
    useEffect(() => {
        if (!active || !("wakeLock" in navigator))
            return;
        let lock: WakeLockSentinel | null = null;
        let alive = true;
        const acquire = async () => {
            try {
                if (document.visibilityState === "visible" && alive)
                    lock = await navigator.wakeLock.request("screen");
            }
            catch {
                lock = null;
            }
        };
        acquire();
        document.addEventListener("visibilitychange", acquire);
        return () => {
            alive = false;
            document.removeEventListener("visibilitychange", acquire);
            lock?.release().catch(() => undefined);
        };
    }, [active]);
}
