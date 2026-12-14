"use client";
import { getClientLanguage } from "@/lib/i18n/client";
import { useTranslation } from "@/components/i18n/language-provider";
import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { motion } from "framer-motion";
import { useMap, useMapsLibrary } from "@vis.gl/react-google-maps";
import { ArrowLeft, Clock, Coffee, ForkKnife, Loader2, MapPin, Mountains, Search, ShoppingBag, Storefront, TrainFront, X, type AppIcon } from "@/components/icons";
import { useTrip } from "@/components/trip/trip-provider";
import { CATEGORY_META } from "@/lib/constants";
import { distanceM, formatDistance } from "@/lib/geo";
export type FoundPlace = {
    id: string;
    name: string;
    address: string | null;
    lat: number;
    lng: number;
    rating: number | null;
    ratingCount: number | null;
    typeLabel: string | null;
    types: string[];
    photoUrl: string | null;
    priceLevel: string | null;
};
const QUICK: {
    label: string;
    query: string;
    icon: AppIcon;
    color: string;
}[] = [
    { label: "맛집", query: "맛집 restaurant", icon: ForkKnife, color: "#F43F5E" },
    { label: "카페", query: "cafe", icon: Coffee, color: "#B45309" },
    { label: "관광명소", query: "tourist attraction", icon: Mountains, color: "#6366F1" },
    { label: "쇼핑", query: "shopping", icon: ShoppingBag, color: "#F59E0B" },
    { label: "편의점", query: "convenience store", icon: Storefront, color: "#10B981" },
    { label: "역", query: "train station", icon: TrainFront, color: "#0284C7" },
];
const FIELDS = ["id", "displayName", "formattedAddress", "location", "rating", "userRatingCount", "types", "primaryTypeDisplayName", "photos", "priceLevel"];
function toFound(p: google.maps.places.Place): FoundPlace | null {
    if (!p.location)
        return null;
    let photoUrl: string | null = null;
    try {
        photoUrl = p.photos?.[0]?.getURI({ maxWidth: 480, maxHeight: 360 }) ?? null;
    }
    catch {
        photoUrl = null;
    }
    return {
        id: p.id,
        name: p.displayName ?? "이름 없는 장소",
        address: p.formattedAddress ?? null,
        lat: p.location.lat(),
        lng: p.location.lng(),
        rating: p.rating ?? null,
        ratingCount: p.userRatingCount ?? null,
        typeLabel: (p as unknown as {
            primaryTypeDisplayName?: string;
        }).primaryTypeDisplayName ?? null,
        types: p.types ?? [],
        photoUrl,
        priceLevel: (p.priceLevel as string | null | undefined) ?? null,
    };
}
/** 글자로 장소를 찾는다. restrict를 주면 그 범위 안에서만 찾는다 (이 지역에서 재검색) */
export async function searchPlacesByText(places: google.maps.PlacesLibrary, text: string, area: {
    bounds?: google.maps.LatLngBounds | null;
    center?: google.maps.LatLng | null;
    restrict?: boolean;
}) {
    const { bounds, center, restrict } = area;
    const { places: found } = await places.Place.searchByText({
        textQuery: text,
        fields: FIELDS,
        language: getClientLanguage(),
        maxResultCount: 15,
        ...(bounds ? (restrict ? { locationRestriction: bounds } : { locationBias: bounds }) : center ? { locationBias: { center, radius: 5000 } } : {}),
    });
    return found.map(toFound).filter((p): p is FoundPlace => Boolean(p));
}
const RECENT_KEY = "rf:recent-search";
function loadRecent(): string[] {
    try {
        return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    }
    catch {
        return [];
    }
}
function pushRecent(q: string) {
    try {
        const next = [q, ...loadRecent().filter((x) => x !== q)].slice(0, 8);
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    }
    catch {
        // 무시
    }
}
type Props = {
    open: boolean;
    onClose: () => void;
    onPick: (place: FoundPlace) => void;
    /** query: 실제로 검색한 글자 (이 지역에서 재검색에 다시 쓴다) */
    onResults: (places: FoundPlace[], label: string, query: string) => void;
    onPickMarker: (markerId: string) => void;
};
export function PlaceSearch({ open, onClose, onPick, onResults, onPickMarker }: Props) {
    const translateUI = useTranslation();
    const map = useMap();
    const places = useMapsLibrary("places");
    const { markers } = useTrip();
    const [query, setQuery] = useState("");
    const [suggestions, setSuggestions] = useState<google.maps.places.PlacePrediction[]>([]);
    const [busy, setBusy] = useState(false);
    const [recent, setRecent] = useState<string[]>([]);
    const token = useRef<google.maps.places.AutocompleteSessionToken | null>(null);
    /** 마지막 요청 번호 (늦게 도착한 이전 응답은 버린다) */
    const req = useRef(0);
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
        req.current += 1;
        if (!open)
            return;
        setQuery("");
        setSuggestions([]);
        setRecent(loadRecent());
        token.current = places ? new places.AutocompleteSessionToken() : null;
        const t = setTimeout(() => input.current?.focus(), 120);
        return () => clearTimeout(t);
    }, [open, places]);
    useEffect(() => {
        if (!places || !query.trim()) {
            setSuggestions([]);
            return;
        }
        let cancelled = false;
        const timer = setTimeout(async () => {
            try {
                const center = map?.getCenter();
                const { suggestions: res } = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
                    input: query,
                    sessionToken: token.current ?? undefined,
                    language: getClientLanguage(),
                    ...(center ? { locationBias: { center, radius: 30000 } } : {}),
                });
                if (!cancelled)
                    setSuggestions(res.map((s) => s.placePrediction).filter((p): p is google.maps.places.PlacePrediction => Boolean(p)));
            }
            catch {
                if (!cancelled)
                    setSuggestions([]);
            }
        }, 180);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [query, places, map]);
    const searchText = async (text: string, label = text) => {
        if (!places || !text.trim())
            return;
        const id = ++req.current;
        setBusy(true);
        pushRecent(label);
        try {
            const list = await searchPlacesByText(places, text, { bounds: map?.getBounds(), center: map?.getCenter() });
            if (id !== req.current)
                return;
            onResults(list, label, text);
            onClose();
        }
        catch {
            if (id !== req.current)
                return;
            onResults([], label, text);
            onClose();
        }
        finally {
            if (id === req.current)
                setBusy(false);
        }
    };
    const pickPrediction = async (p: google.maps.places.PlacePrediction) => {
        const id = ++req.current;
        setBusy(true);
        try {
            const place = p.toPlace();
            await place.fetchFields({ fields: FIELDS });
            if (id !== req.current)
                return;
            const found = toFound(place);
            if (found) {
                pushRecent(found.name);
                onPick(found);
                onClose();
            }
        }
        finally {
            if (id === req.current)
                setBusy(false);
            token.current = places ? new places.AutocompleteSessionToken() : null;
        }
    };
    const center = map?.getCenter();
    const q = query.trim().toLowerCase();
    const savedMatches = q ? markers.filter((m) => m.name.toLowerCase().includes(q)).slice(0, 4) : [];
    return (<Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Content asChild aria-describedby={undefined} onOpenAutoFocus={(e) => {
            e.preventDefault();
            input.current?.focus();
        }}>
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.18 }} className="fixed inset-0 z-[45] flex flex-col bg-background outline-none">
          <Dialog.Title className="sr-only">{translateUI("장소 검색")}</Dialog.Title>
          <motion.div initial={{ y: -12 }} animate={{ y: 0 }} transition={{ type: "spring", stiffness: 500, damping: 40 }} className="px-3 pt-safe">
            <form className="mt-2 flex h-[52px] items-center gap-1 rounded-2xl bg-white pl-1 pr-2 shadow-card ring-1 ring-black/5" onSubmit={(e) => {
            e.preventDefault();
            searchText(query);
        }}>
              <button type="button" aria-label={translateUI("닫기")} onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-xl text-ink active:bg-fill">
                <ArrowLeft className="h-[22px] w-[22px]"/>
              </button>
              <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={translateUI("장소, 맛집, 역 이름 검색")} enterKeyHint="search" className="h-full min-w-0 flex-1 bg-transparent text-base font-medium outline-none placeholder:text-ink-subtle"/>
              {translateUI(busy ? (<Loader2 className="h-5 w-5 animate-spin text-ink-subtle"/>) : query ? (<button type="button" aria-label={translateUI("지우기")} onClick={() => setQuery("")} className="flex h-8 w-8 items-center justify-center rounded-full bg-fill text-ink-muted">
                  <X className="h-4 w-4"/>
                </button>) : null)}
            </form>
          </motion.div>

          <div className="no-scrollbar mt-3 flex gap-2 overflow-x-auto px-3 pb-1">
            {translateUI(QUICK.map((c) => (<button key={c.label} type="button" onClick={() => searchText(c.query, c.label)} className="press flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-white pl-1.5 pr-3.5 text-sm font-semibold shadow-[0_1px_2px_rgba(15,18,34,0.06)] ring-1 ring-border">
                <span className="flex h-7 w-7 items-center justify-center rounded-full text-white" style={{ backgroundColor: c.color }}>
                  <c.icon weight="fill" className="h-4 w-4"/>
                </span>
                {translateUI(c.label)}
              </button>)))}
          </div>

          <div className="mt-2 flex-1 overflow-y-auto px-3 pb-10">
            {translateUI(savedMatches.length > 0 && (<section className="mb-3">
                <p className="px-2 pb-1.5 pt-2 text-[12px] font-bold text-ink-subtle">{translateUI("우리 지도에 저장된 장소")}</p>
                <ul className="overflow-hidden rounded-2xl bg-white shadow-card">
                  {translateUI(savedMatches.map((m) => {
                const meta = CATEGORY_META[m.category];
                return (<li key={m.id} className="border-b border-border/70 last:border-0">
                        <button type="button" onClick={() => {
                        onPickMarker(m.id);
                        onClose();
                    }} className="flex min-h-[56px] w-full items-center gap-3 px-3 text-left active:bg-fill">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white" style={{ backgroundColor: meta.color }}>
                            <meta.icon weight="fill" className="h-[18px] w-[18px]"/>
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-semibold">{translateUI(m.name)}</span>
                            <span className="block truncate text-xs text-ink-muted">{translateUI(m.address ?? meta.label)}</span>
                          </span>
                        </button>
                      </li>);
            }))}
                </ul>
              </section>))}

            {translateUI(suggestions.length > 0 ? (<ul className="overflow-hidden rounded-2xl bg-white shadow-card">
                {translateUI(suggestions.map((s) => (<li key={s.placeId} className="border-b border-border/70 last:border-0">
                    <button type="button" onClick={() => pickPrediction(s)} className="flex min-h-[60px] w-full items-center gap-3 px-3 text-left active:bg-fill">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-fill text-ink-muted">
                        <MapPin weight="fill" className="h-[18px] w-[18px]"/>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">{translateUI(s.mainText?.text ?? s.text.text)}</span>
                        {translateUI(s.secondaryText && <span className="block truncate text-xs text-ink-muted">{translateUI(s.secondaryText.text)}</span>)}
                      </span>
                      {translateUI(s.distanceMeters != null && <span className="shrink-0 text-xs font-semibold text-ink-subtle">{translateUI(formatDistance(s.distanceMeters))}</span>)}
                    </button>
                  </li>)))}
                <li>
                  <button type="button" onClick={() => searchText(query)} className="flex min-h-[52px] w-full items-center gap-3 px-3 text-left text-sm font-semibold text-primary active:bg-fill">
                    <Search className="h-5 w-5"/>
                    {/* 검색어는 사용자가 쓴 그대로 둔다 (번역 사전에 걸리면 글자가 바뀐다) */}
                    {translateUI("‘{0}’ 검색 결과 모두 보기").replace("{0}", query)}</button>
                </li>
              </ul>) : (!query &&
            recent.length > 0 && (<section>
                  <p className="px-2 pb-1.5 pt-2 text-[12px] font-bold text-ink-subtle">{translateUI("최근 검색")}</p>
                  <ul className="overflow-hidden rounded-2xl bg-white shadow-card">
                    {translateUI(recent.map((r) => (<li key={r} className="border-b border-border/70 last:border-0">
                        <button type="button" onClick={() => setQuery(r)} className="flex min-h-[52px] w-full items-center gap-3 px-3 text-left active:bg-fill">
                          <Clock className="h-5 w-5 text-ink-subtle"/>
                          <span className="flex-1 truncate font-medium">{translateUI(r)}</span>
                        </button>
                      </li>)))}
                  </ul>
                </section>)))}
            {translateUI(!places && <p className="mt-6 text-center text-sm text-ink-muted">{translateUI("검색을 준비하고 있어요…")}</p>)}
            {translateUI(center && query && suggestions.length === 0 && !busy && places && <p className="mt-6 text-center text-sm text-ink-muted">{translateUI("검색어를 입력하고 키보드의 검색을 눌러 보세요.")}</p>)}
          </div>
        </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>);
}
export function distanceFrom(center: google.maps.LatLng | undefined | null, p: {
    lat: number;
    lng: number;
}) {
    if (!center)
        return null;
    return distanceM({ lat: center.lat(), lng: center.lng() }, p);
}
export function priceLabel(level: string | null) {
    const n = { INEXPENSIVE: 1, MODERATE: 2, EXPENSIVE: 3, VERY_EXPENSIVE: 4 }[level ?? ""] ?? 0;
    return n ? "₩".repeat(n) : null;
}
