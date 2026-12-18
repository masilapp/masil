import "server-only";
import { isLlmConfigured, llm, models } from "@/lib/server/llm";

/**
 * 일본어 고유명사(역·노선·정류장·행선지·운행 안내)를 한국어로 바꾼다.
 * 같은 이름이 반복해서 나오므로 인스턴스 메모리에 캐시하고, 실패하면 원문을 그대로 쓴다.
 */
const JAPANESE = /[぀-ヿ㐀-鿿ｦ-ﾟ]/;
const HANGUL = /[가-힣]/;
const cache = new Map<string, string>();
const pending = new Map<string, Promise<void>>();
const MAX_CACHE = 5000;

export const needsKoreanize = (s: string) => JAPANESE.test(s) && !HANGUL.test(s);

async function translateBatch(texts: string[]): Promise<void> {
  const res = await llm().messages.create(
    {
      model: models.fast,
      max_tokens: 2000,
      system:
        "일본 대중교통·지명 텍스트를 한국어로 옮기는 번역기야. 역·정류장·지명은 국립국어원 일본어 표기법으로 음역하고(예: 錦糸町→긴시초, 住吉→스미요시, 渋谷→시부야), " +
        "노선명의 線은 '선'으로(新宿線→신주쿠선, 半蔵門線→한조몬선), 行き는 '행', 方面은 '방면'으로 옮겨. 문장(운행 안내)은 자연스러운 한국어로 번역해. " +
        "입력과 같은 순서·같은 개수의 JSON 문자열 배열만 출력해. 다른 말은 하지 마.",
      messages: [{ role: "user", content: JSON.stringify(texts) }],
    },
    { timeout: 6000, maxRetries: 0 },
  );
  const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  const out = JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1)) as unknown;
  if (!Array.isArray(out) || out.length !== texts.length) return;
  texts.forEach((t, i) => {
    const v = out[i];
    if (typeof v === "string" && v.trim() && v.length < 400) cache.set(t, v.trim());
  });
  while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value as string);
}

/** 응답을 보낸 뒤에도 번역이 끝날 때까지 함수가 살아 있게 한다 (Vercel 요청 컨텍스트가 있을 때만) */
function keepAlive(work: Promise<unknown>) {
  const ctx = (globalThis as { [k: symbol]: { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined } | undefined })[
    Symbol.for("@vercel/request-context")
  ];
  try {
    ctx?.get?.()?.waitUntil?.(work);
  } catch {
    // 컨텍스트가 없으면(로컬) 그냥 둔다
  }
}

/** 문자열 목록 → 한국어 대응표 (번역 못 한 건 원문) */
export async function koreanize(texts: string[], maxWaitMs = 2500): Promise<Map<string, string>> {
  const unique = Array.from(new Set(texts.filter(needsKoreanize)));
  const missing = unique.filter((t) => !cache.has(t));
  if (missing.length && isLlmConfigured()) {
    const fresh = missing.filter((text) => !pending.has(text));
    let queue = Promise.resolve();
    for (let i = 0; i < fresh.length; i += 60) {
      const batch = fresh.slice(i, i + 60);
      queue = queue.then(() => translateBatch(batch)).catch(() => undefined).finally(() => {
        batch.forEach((text) => pending.delete(text));
      });
      batch.forEach((text) => pending.set(text, queue));
    }
    const work = Promise.all(new Set(missing.map((text) => pending.get(text))));
    keepAlive(work);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([work, new Promise<void>((resolve) => { timer = setTimeout(resolve, maxWaitMs); })]);
    } finally {
      clearTimeout(timer);
    }
  }
  return new Map(unique.map((t) => [t, cache.get(t) ?? t]));
}

const SKIP_KEY = /(^id$|Id$|^code$|Uri$|url$|Url$|polyline$|color$|Color$|time$|Time$|At$)/;

/** 응답 객체 안의 일본어 문자열을 한국어로 바꾼 사본을 돌려준다 (id·코드·URL 등은 건드리지 않는다). */
export async function koreanizeDeep<T>(value: T, maxWaitMs?: number): Promise<T> {
  const found: string[] = [];
  const collect = (v: unknown, key: string) => {
    if (typeof v === "string") { if (!SKIP_KEY.test(key) && needsKoreanize(v)) found.push(v); return; }
    if (Array.isArray(v)) return v.forEach((x) => collect(x, key));
    if (v && typeof v === "object") Object.entries(v).forEach(([k, x]) => collect(x, k));
  };
  collect(value, "");
  if (!found.length) return value;
  const map = await koreanize(found, maxWaitMs);
  const replace = (v: unknown, key: string): unknown => {
    if (typeof v === "string") return SKIP_KEY.test(key) ? v : map.get(v) ?? v;
    if (Array.isArray(v)) return v.map((x) => replace(x, key));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, replace(x, k)]));
    return v;
  };
  return replace(value, "") as T;
}
