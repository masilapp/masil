import { NextResponse } from "next/server";
import { computeAuto, computeDirections, takeBudget, UpstreamError, type DirectionsMode, type DirectionsRoute } from "@/lib/server/directions";
import { createClient } from "@/lib/supabase/server";
import { getServerLanguage } from "@/lib/i18n/server";
import { koreanize, koreanizeDeep } from "@/lib/server/koreanize";
import { mapConcurrent } from "@/lib/concurrency";

/**
 * 한국어 사용자에게는 일본어 역·노선명을 한국어로 바꿔 준다.
 * 처음 보는 이름은 번역(LLM)이 1~3초 걸리므로 오래 붙잡지 않고, 늦은 번역은 캐시에 남겨 다음 요청에 쓴다.
 */
const localize = <T,>(v: T, quick = false) => (getServerLanguage() === "ko" ? koreanizeDeep(v, quick ? 700 : 2500) : Promise.resolve(v));

type Point = { lat: number; lng: number };
type Body = {
  labels?: unknown;
  /** 단일 구간 */
  from?: Point;
  to?: Point;
  mode?: DirectionsMode | "AUTO";
  departureTime?: string;
  /** 번역을 짧게만 기다린다 (일정 경로처럼 먼저 그리고 나중에 이름을 바꾸는 화면) */
  quick?: boolean;
  /** 여러 지점을 순서대로 잇는 경로 (루트 재생용) */
  points?: Point[];
};

const valid = (p?: Point): p is Point => Boolean(p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180);

export type DirectionsResponse = { route: DirectionsRoute | null } | { legs: (DirectionsRoute | null)[] };

export async function POST(request: Request) {
  const supabase = createClient();
  // 서명된 세션 토큰을 로컬에서 검증한다 (인증 서버 왕복 없이)
  const { data: auth } = await supabase.auth.getClaims();
  const user = auth?.claims?.sub ? { id: auth.claims.sub } : null;
  if (!user) return NextResponse.json({ error: "로그인이 필요해요." }, { status: 401 });

  const parsed: unknown = await request.json().catch(() => null);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return NextResponse.json({ error: "출발지와 도착지가 필요해요." }, { status: 400 });
  }
  const body = parsed as Body;
  const tooMany = () => NextResponse.json({ error: "잠시 후 다시 시도해 주세요." }, { status: 429 });

  if (body.labels !== undefined) {
    const { labels } = body;
    if (!Array.isArray(labels) || labels.length > 60 || labels.some((label) => typeof label !== "string" || label.length >= 400)) {
      return NextResponse.json({ error: "잘못된 요청이에요." }, { status: 400 });
    }
    if (getServerLanguage() !== "ko" || !labels.length) return NextResponse.json({ labels: {} });
    if (!takeBudget(user.id, Math.ceil(labels.length / 10))) return tooMany();
    return NextResponse.json({ labels: Object.fromEntries(await koreanize(labels, 6500)) });
  }

  const key = process.env.GOOGLE_MAPS_SERVER_KEY;
  if (!key) return NextResponse.json({ error: "경로 API가 설정되지 않았어요." }, { status: 503 });

  if (Array.isArray(body.points)) {
    const points = body.points.filter(valid).slice(0, 25);
    if (points.length < 2) return NextResponse.json({ legs: [] });
    if (!takeBudget(user.id, points.length - 1)) return tooMany();
    // 동시 외부 호출을 4개로 제한
    const legs = await mapConcurrent(points.slice(0, -1), 4, (from, i) =>
      computeAuto(from, points[i + 1], key).catch(() => null),
    );
    return NextResponse.json({ legs: await localize(legs) });
  }

  if (!valid(body.from) || !valid(body.to)) return NextResponse.json({ error: "출발지와 도착지가 필요해요." }, { status: 400 });
  if (!takeBudget(user.id, 1)) return tooMany();
  const mode = body.mode ?? "AUTO";
  if(!["AUTO","WALK","TRANSIT","DRIVE"].includes(mode))return NextResponse.json({error:"잘못된 이동 수단이에요."},{status:400});
  if(body.departureTime && (typeof body.departureTime!=="string" || !Number.isFinite(Date.parse(body.departureTime))))return NextResponse.json({error:"출발 시간을 확인해 주세요."},{status:400});
  try {
    const route =
      mode === "AUTO"
        ? await computeAuto(body.from, body.to, key, body.departureTime)
        : await computeDirections(body.from, body.to, mode, key, body.departureTime);
    return NextResponse.json({ route: await localize(route, body.quick === true) });
  } catch (e) {
    if (e instanceof UpstreamError) return NextResponse.json({ error: "경로 서비스에 일시적인 문제가 있어요." }, { status: 502 });
    throw e;
  }
}
