"use client";
import { useTranslation } from "@/components/i18n/language-provider";
import { usePlaceNames } from "@/hooks/use-place-names";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { seedLiveQuery, useLiveQuery, unwrap } from "@/hooks/use-live-query";
import { usePathname } from "next/navigation";
import { CURRENCIES } from "@/lib/constants";
import { createClient } from "@/lib/supabase/client";
import type { Marker, Profile, Trip, TripMember } from "@/types/db";
type TripContextValue = {
    displayCurrency: string;
    setDisplayCurrency: (currency: string) => void;
    trip: Trip;
    refreshTrip: () => Promise<void>;
    me: Profile;
    members: TripMember[];
    memberName: (userId: string | null | undefined) => string;
    memberById: (userId: string | null | undefined) => TripMember | undefined;
    isOwner: boolean;
    markers: Marker[];
    markersLoading: boolean;
    refreshMarkers: () => Promise<void>;
    setMarkers: React.Dispatch<React.SetStateAction<Marker[]>>;
    dateFilter: string | null;
    setDateFilter: (date: string | null) => void;
    focusMarkerId: string | null;
    setFocusMarkerId: (id: string | null) => void;
};
const MARKER_ROUTES = new Set([
    "map", "schedule", "story", "album", "expenses",
    "more/polls", "more/report", "more/settings", "more/transit",
]);
const EMPTY_MARKERS: Marker[] = [];
const TripContext = createContext<TripContextValue | null>(null);
export function TripProvider({ initialTrip, me, initialMembers, children, }: {
    initialTrip: Trip;
    me: Profile;
    initialMembers: TripMember[];
    children: React.ReactNode;
}) {
    const translateUI = useTranslation();
    const tripId = initialTrip.id;
    const route = usePathname().split("/").slice(3).join("/");
    const needsMarkers = MARKER_ROUTES.has(route);
    useState(() => {
        seedLiveQuery(`trip:${tripId}`, initialTrip);
        seedLiveQuery(`members:${tripId}`, initialMembers);
        return null;
    });
    const supabase = createClient();
    const { data: trip, refresh: refreshTrip } = useLiveQuery<Trip>(`trip:${tripId}`, async () => {
        const { data, error } = await supabase.from("trips").select("*").eq("id", tripId).single();
        if (error)
            throw error;
        return data as Trip;
    }, [{ table: "trips", filter: `id=eq.${tripId}` }], initialTrip);
    const { data: members } = useLiveQuery<TripMember[]>(`members:${tripId}`, async () => {
        const rows = await unwrap<TripMember[]>(supabase.from("trip_members").select("*").eq("trip_id", tripId).order("joined_at"));
        const ids = rows.map((r) => r.user_id);
        const profiles = ids.length ? await unwrap<Profile[]>(supabase.from("profiles").select("*").in("id", ids)) : [];
        return rows.map((r) => ({ ...r, profile: profiles.find((p) => p.id === r.user_id) ?? null }));
    }, [{ table: "trip_members", filter: `trip_id=eq.${tripId}` }], initialMembers);
    const { data: markers, setData: setMarkers, loading: markersLoading, refresh: refreshMarkers, } = useLiveQuery<Marker[]>(needsMarkers ? `markers:${tripId}` : null, () => unwrap<Marker[]>(supabase.from("markers").select("*").eq("trip_id", tripId).order("order_index").order("created_at")), [{ table: "markers", filter: `trip_id=eq.${tripId}` }], EMPTY_MARKERS);
    // 한국어가 아닌 언어에서는 장소 이름을 현지·영문 이름으로
    usePlaceNames(markers);
    const [displayCurrency, setCurrency] = useState("KRW");
    useEffect(() => { try {
        const saved = localStorage.getItem(`rf:currency:${tripId}`);
        if (CURRENCIES.some(c => c.code === saved))
            setCurrency(saved!);
    }
    catch { } }, [tripId]);
    const setDisplayCurrency = useCallback((currency: string) => { if (!CURRENCIES.some(c => c.code === currency))
        return; setCurrency(currency); try {
        localStorage.setItem(`rf:currency:${tripId}`, currency);
    }
    catch { } }, [tripId]);
    const [dateFilter, setDateFilter] = useState<string | null>(null);
    const [focusMarkerId, setFocusMarkerId] = useState<string | null>(null);
    const memberById = useCallback((id: string | null | undefined) => members.find((m) => m.user_id === id), [members]);
    const memberName = useCallback((id: string | null | undefined) => {
        if (!id)
            return "알 수 없음";
        if (id === me.id)
            return "나";
        return memberById(id)?.profile?.display_name ?? "멤버";
    }, [me.id, memberById]);
    const value = useMemo<TripContextValue>(() => ({
        displayCurrency, setDisplayCurrency,
        trip,
        refreshTrip,
        me,
        members,
        memberName,
        memberById,
        isOwner: members.some((m) => m.user_id === me.id && m.role === "owner"),
        markers,
        markersLoading,
        refreshMarkers,
        setMarkers,
        dateFilter,
        setDateFilter,
        focusMarkerId,
        setFocusMarkerId,
    }), [displayCurrency, setDisplayCurrency, trip, refreshTrip, me, members, memberName, memberById, markers, markersLoading, refreshMarkers, setMarkers, dateFilter, focusMarkerId]);
    return <TripContext.Provider value={value}>{translateUI(children)}</TripContext.Provider>;
}
export function useTrip() {
    const ctx = useContext(TripContext);
    if (!ctx)
        throw new Error("useTrip must be used within TripProvider");
    return ctx;
}
