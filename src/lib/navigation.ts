import type { DirectionsRoute, DirectionsStep } from "@/lib/server/directions";
import { cumulative, decodePolyline, distanceM, type LatLng } from "@/lib/geo";

/** 실시간 안내용으로 펼친 경로: 단계별 선을 하나로 이어 붙이고 각 단계의 시작·끝 거리를 기록한다 */
export type NavRoute = {
    route: DirectionsRoute;
    path: LatLng[];
    acc: number[];
    total: number;
    steps: { step: DirectionsStep; start: number; end: number }[];
};

export function buildNavRoute(route: DirectionsRoute): NavRoute | null {
    const stepPaths = route.steps.map((s) => (s.polyline ? decodePolyline(s.polyline) : []));
    if (route.steps.length && stepPaths.every((p) => p.length > 1)) {
        const path: LatLng[] = [];
        const bounds: number[] = [];
        stepPaths.forEach((p) => {
            bounds.push(path.length);
            path.push(...(path.length ? p.slice(1) : p));
        });
        const acc = cumulative(path);
        const steps = route.steps.map((step, i) => ({
            step,
            start: acc[Math.max(0, bounds[i] - (i ? 1 : 0))] ?? 0,
            end: i + 1 < bounds.length ? acc[bounds[i + 1] - 1] : acc[acc.length - 1],
        }));
        return { route, path, acc, total: acc[acc.length - 1], steps };
    }
    // 단계별 선이 없으면 전체 선을 단계 거리 비율로 나눈다
    const path = route.polyline ? decodePolyline(route.polyline) : [];
    if (path.length < 2)
        return null;
    const acc = cumulative(path);
    const total = acc[acc.length - 1];
    const sum = route.steps.reduce((a, s) => a + s.distanceM, 0) || 1;
    let at = 0;
    const steps = route.steps.map((step) => {
        const start = at;
        at += (step.distanceM / sum) * total;
        return { step, start, end: at };
    });
    return { route, path, acc, total, steps };
}

/** 위도 기준 평면 근사 (수 km 안에서는 충분히 정확하다) */
function project(origin: LatLng) {
    const kx = 111320 * Math.cos((origin.lat * Math.PI) / 180);
    const ky = 110540;
    return (p: LatLng) => ({ x: (p.lng - origin.lng) * kx, y: (p.lat - origin.lat) * ky });
}

export type Snap = {
    /** 경로 시작부터 잰 진행 거리 */
    along: number;
    /** 경로에서 벗어난 거리 */
    off: number;
    point: LatLng;
};

/** 현재 위치를 경로 위에 붙인다. 지난번 위치(hint) 근처를 먼저 찾아 겹치는 길에서 앞뒤로 튀지 않게 한다 */
export function snapToRoute(nav: NavRoute, pos: LatLng, hint: number | null): Snap {
    const toXY = project(pos);
    const scan = (from: number, to: number) => {
        let best: Snap | null = null;
        for (let i = 0; i < nav.path.length - 1; i++) {
            if (nav.acc[i + 1] < from || nav.acc[i] > to)
                continue;
            const a = toXY(nav.path[i]);
            const b = toXY(nav.path[i + 1]);
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len2 = dx * dx + dy * dy;
            const t = len2 ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / len2)) : 0;
            const px = a.x + dx * t;
            const py = a.y + dy * t;
            const off = Math.hypot(px, py);
            if (!best || off < best.off) {
                const seg = nav.acc[i + 1] - nav.acc[i];
                best = {
                    along: nav.acc[i] + seg * t,
                    off,
                    point: { lat: nav.path[i].lat + (nav.path[i + 1].lat - nav.path[i].lat) * t, lng: nav.path[i].lng + (nav.path[i + 1].lng - nav.path[i].lng) * t },
                };
            }
        }
        return best;
    };
    const near = hint != null ? scan(hint - 150, hint + 1500) : null;
    if (near && near.off < 40)
        return near;
    const all = scan(-Infinity, Infinity)!;
    return near && near.off <= all.off + 15 ? near : all;
}

export type NavProgress = {
    stepIndex: number;
    /** 지금 단계에서 남은 거리 */
    stepLeftM: number;
    /** 지금 단계에서 진행한 비율 (0~1) */
    stepFraction: number;
    leftM: number;
    leftSec: number;
    /** 도착 예정 시각 (ms) */
    arrival: number;
};

export function navProgress(nav: NavRoute, along: number, now = Date.now()): NavProgress {
    let stepIndex = nav.steps.findIndex((s) => along < s.end);
    if (stepIndex < 0)
        stepIndex = nav.steps.length - 1;
    const cur = nav.steps[stepIndex];
    const len = Math.max(1, cur.end - cur.start);
    const stepFraction = Math.max(0, Math.min(1, (along - cur.start) / len));
    const stepLeftM = Math.max(0, cur.end - along);
    const leftSec = cur.step.durationSec * (1 - stepFraction) + nav.steps.slice(stepIndex + 1).reduce((a, s) => a + s.step.durationSec, 0);
    let arrival = now + leftSec * 1000;
    // 대중교통은 시간표가 정해져 있어서 걷는 속도와 상관없이 그 차를 타야 도착한다
    const scheduled = nav.route.arrivalTime ? Date.parse(nav.route.arrivalTime) : NaN;
    if (nav.route.mode === "TRANSIT" && Number.isFinite(scheduled))
        arrival = Math.max(arrival, scheduled);
    return { stepIndex, stepLeftM, stepFraction, leftM: Math.max(0, nav.total - along), leftSec: Math.max(0, (arrival - now) / 1000), arrival };
}

/** 두 점 사이 방위각 (도, 북쪽 0) */
export function bearing(a: LatLng, b: LatLng) {
    const toRad = (d: number) => (d * Math.PI) / 180;
    const y = Math.sin(toRad(b.lng - a.lng)) * Math.cos(toRad(b.lat));
    const x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) - Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lng - a.lng));
    return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function arrivedAt(pos: LatLng, dest: LatLng, nav: NavRoute | null, along: number | null) {
    return distanceM(pos, dest) < 35 || (nav != null && along != null && nav.total - along < 20);
}

/** 경로에서 from~to 거리 구간만 잘라 낸다 */
export function subPath(nav: NavRoute, from: number, to: number): LatLng[] {
    const a = Math.max(0, from);
    const b = Math.min(nav.total, to);
    if (b <= a)
        return [];
    const at = (d: number) => {
        let lo = 0;
        let hi = nav.acc.length - 1;
        while (lo < hi - 1) {
            const mid = (lo + hi) >> 1;
            if (nav.acc[mid] <= d)
                lo = mid;
            else
                hi = mid;
        }
        const seg = nav.acc[hi] - nav.acc[lo] || 1;
        const t = Math.max(0, Math.min(1, (d - nav.acc[lo]) / seg));
        return { index: lo, point: { lat: nav.path[lo].lat + (nav.path[hi].lat - nav.path[lo].lat) * t, lng: nav.path[lo].lng + (nav.path[hi].lng - nav.path[lo].lng) * t } };
    };
    const start = at(a);
    const end = at(b);
    return [start.point, ...nav.path.slice(start.index + 1, end.index + 1), end.point];
}
