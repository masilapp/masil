"use client";
import { useMountOnOpen } from "@/hooks/use-mount-on-open";
import { useTranslation } from "@/components/i18n/language-provider";
import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, TouchSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { ArrowDownWideNarrow, MapPin, Plus } from "@/components/icons";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { useTrip } from "@/components/trip/trip-provider";
import { DayPager, useSwipe } from "@/components/schedule/day-pager";
import type { ItemDraft } from "@/components/schedule/item-sheet";
import { TimelineItem } from "@/components/schedule/timeline-item";
import { useScheduleItems } from "@/hooks/use-trip-data";
import { MealPreferencesButton } from "@/components/schedule/meal-preferences";
import { mealPreferences, mealsForDay, showMealItem } from "@/lib/meal-preferences";
import { CATEGORY_META } from "@/lib/constants";
import { todayISO, tripDays } from "@/lib/date";
import { insertByTime, isMeal, renumber, sortByTime, sortItems } from "@/lib/schedule";
import { createClient } from "@/lib/supabase/client";
import type { Marker, ScheduleItem } from "@/types/db";

const ScheduleItemSheet = dynamic(() => import("@/components/schedule/item-sheet").then((m) => m.ScheduleItemSheet), { ssr: false });
export type ScheduleSlots = {
    header?: (date: string) => React.ReactNode;
    /** 날짜 칩 아래 보조 정보 */
    dayExtra?: (date: string) => React.ReactNode;
    /** 타임라인 시간 아래 보조 정보 */
    itemAside?: (item: ScheduleItem, date: string) => React.ReactNode;
    /** 타임라인 제목 오른쪽 액션 */
    timelineActions?: (date: string, items: ScheduleItem[]) => React.ReactNode;
    footer?: (date: string, items: ScheduleItem[]) => React.ReactNode;
    itemBadge?: (item: ScheduleItem, marker: Marker | null, date: string) => React.ReactNode;
    addPlace?: (opts: {
        category: Marker["category"];
        date: string;
        onCreated: (m: Marker) => void;
    }) => void;
    createPoll?: (item: ScheduleItem) => void;
};
export function ScheduleView({ slots }: {
    slots?: ScheduleSlots;
}) {
    const translateUI = useTranslation();
    const router = useRouter();
    const { trip, markers, setFocusMarkerId } = useTrip();
    const supabase = createClient();
    const { data: allItems, loading, setData, refresh } = useScheduleItems(trip.id);
    const days = useMemo(() => tripDays(trip.start_date, trip.end_date), [trip.start_date, trip.end_date]);
    const [index, setIndex] = useState(() => Math.max(0, days.indexOf(todayISO())));
    const [sheetOpen, setSheetOpen] = useState(false);
    const mountItemSheet = useMountOnOpen(sheetOpen);
    const [editing, setEditing] = useState<ScheduleItem | null>(null);
    const [pendingMarkerId, setPendingMarkerId] = useState<string | null>(null);
    const preferences = mealPreferences(trip);
    // 기본값·날짜별 설정이 바뀌면 빈 식사 칸을 다시 채운다
    const mealKey = `${preferences.enabled}:${preferences.meals.join(",")}:${JSON.stringify(trip.meal_slots_by_day ?? {})}`;
    const date = days[Math.min(index, days.length - 1)];
    const dayMeals = useMemo(() => (date ? mealsForDay(trip, date).meals : []), [trip, date]);
    useEffect(() => {
        supabase.rpc("ensure_meal_slots", { tid: trip.id }).then(({ error }) => {
            if (error)
                console.error(error);
            else void refresh();
        });
    }, [supabase, trip.id, trip.start_date, trip.end_date, mealKey, refresh]);
    const items = useMemo(() => sortItems(allItems.filter((i) => i.date === date && showMealItem(i, dayMeals))), [allItems, date, dayMeals]);
    // 새 일정 추천 시각: 그날 마지막 시간 + 1시간 (없으면 10:00)
    const suggestedTime = useMemo(() => {
        const last = items.map((i) => i.time?.slice(0, 5)).filter((x): x is string => Boolean(x)).sort().pop();
        if (!last) return "10:00";
        const [h, m] = last.split(":").map(Number);
        return `${String(Math.min(23, h + 1)).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    }, [items]);
    const markerById = useCallback((id: string | null) => (id ? markers.find((m) => m.id === id) ?? null : null), [markers]);
    const scheduledMarkerIds = new Set(allItems.map((i) => i.marker_id).filter(Boolean));
    const stops = useMemo(() => {
        const map = new Map<string, number>();
        let n = 0;
        items.forEach((i) => {
            if (i.marker_id && markers.some((m) => m.id === i.marker_id))
                map.set(i.id, ++n);
        });
        return map;
    }, [items, markers]);
    const nowId = useMemo(() => {
        if (date !== todayISO())
            return null;
        const now = new Date();
        const hm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
        const timed = items.filter((i) => i.time);
        const current = [...timed].reverse().find((i) => i.time!.slice(0, 5) <= hm);
        return current?.id ?? null;
    }, [items, date]);
    const unscheduled = markers.filter((m) => m.date_tag === date && !scheduledMarkerIds.has(m.id));
    const swipe = useSwipe(() => setIndex((i) => Math.min(days.length - 1, i + 1)), () => setIndex((i) => Math.max(0, i - 1)));
    const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
    const persistOrder = async (ordered: ScheduleItem[]) => {
        const { next, changed } = renumber(ordered);
        const updatedIds = new Set(next.map(item => item.id));
        setData((prev) => [...prev.filter((i) => !updatedIds.has(i.id)), ...next]);
        const results = await Promise.all(changed.map((it) => supabase.from("schedule_items").update({ order_index: it.order_index }).eq("id", it.id)));
        if (results.some((r) => r.error))
            toast.error(translateUI("순서를 저장하지 못했어요."));
    };
    const onDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;
        if (!over || active.id === over.id)
            return;
        const from = items.findIndex((i) => i.id === active.id);
        const to = items.findIndex((i) => i.id === over.id);
        persistOrder(arrayMove(items, from, to));
    };
    const linkMarkerDate = async (markerId: string | null, d: string) => {
        if (!markerId)
            return;
        const m = markerById(markerId);
        if (m && m.date_tag !== d)
            await supabase.from("markers").update({ date_tag: d }).eq("id", markerId);
    };
    const saveItem = async (draft: ItemDraft) => {
        const { id, ...fields } = draft;
        if (id) {
            const before = allItems.find((i) => i.id === id);
            const { error } = await supabase.from("schedule_items").update(fields).eq("id", id);
            if (error)
                return void toast.error(translateUI("저장하지 못했어요."));
            await linkMarkerDate(fields.marker_id, fields.date);
            const updated = { ...(before as ScheduleItem), ...fields };
            const others = items.filter((i) => i.id !== id);
            if (before?.time !== fields.time)
                await persistOrder(insertByTime(others, updated));
            else
                setData((prev) => prev.map((i) => (i.id === id ? updated : i)));
            return;
        }
        const { data, error } = await supabase
            .from("schedule_items")
            .insert({ ...fields, trip_id: trip.id, order_index: 9999 })
            .select()
            .single();
        if (error || !data)
            return void toast.error(translateUI("일정을 추가하지 못했어요."));
        await linkMarkerDate(fields.marker_id, fields.date);
        await persistOrder(insertByTime(items, data as ScheduleItem));
        toast.success(translateUI("일정에 추가했어요."));
    };
    const deleteItem = async (item: ScheduleItem) => {
        if (isMeal(item.type)) {
            const cleared = { title: null, marker_id: null, tabelog_url: null, tabelog_score: null, tabelog_budget: null };
            setData((prev) => prev.map((i) => (i.id === item.id ? { ...i, ...cleared } : i)));
            await supabase.from("schedule_items").update(cleared).eq("id", item.id);
            return;
        }
        setData((prev) => prev.filter((i) => i.id !== item.id));
        const { error } = await supabase.from("schedule_items").delete().eq("id", item.id);
        if (error)
            toast.error(translateUI("삭제하지 못했어요."));
    };
    const quickAdd = async (m: Marker) => {
        await saveItem({
            date,
            time: null,
            type: m.category === "hotel" ? "checkin" : "spot",
            title: m.name,
            marker_id: m.id,
            flight_id: null,
            tabelog_url: null,
            tabelog_score: null,
            tabelog_budget: null,
        });
    };
    const openItem = (item: ScheduleItem) => {
        const marker = markerById(item.marker_id);
        if (marker) {
            setFocusMarkerId(marker.id);
            router.push(`/trips/${trip.id}/map`);
            return;
        }
        if (item.flight_id) {
            router.push(`/trips/${trip.id}/more/flights`);
            return;
        }
        setEditing(item);
        setPendingMarkerId(null);
        setSheetOpen(true);
    };
    if (!date)
        return null;
    return (<div {...swipe} className="min-h-[70dvh]">
      <div className="glass sticky top-0 z-20 -mx-4 px-4 pb-3 pt-safe shadow-[0_1px_0_rgba(15,18,34,0.05)] lg:top-3 lg:mx-0 lg:mt-3 lg:rounded-3xl lg:px-5 lg:pb-4 lg:pt-1 lg:shadow-card lg:ring-1 lg:ring-border/60">
        <div className="flex h-12 items-center justify-between">
          <h1 className="text-[22px] font-extrabold tracking-tight">{translateUI("일정")}</h1>
          <div className="flex min-w-0 items-center gap-2">
            <p className="truncate text-xs font-semibold text-ink-muted">{trip.destination ?? trip.name}</p>
            {date && <MealPreferencesButton date={date} dayIndex={Math.min(index, days.length - 1)} />}
          </div>
        </div>
        <DayPager days={days} index={index} onChange={setIndex} renderExtra={slots?.dayExtra}/>
      </div>

      <div className="lg:mt-4 lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-start lg:gap-8">
      <div className="lg:sticky lg:top-[calc(var(--safe-t)+176px)]">{translateUI(slots?.header?.(date))}</div>
      <div className="min-w-0">
      <div className="mt-4 flex items-center justify-between gap-2 lg:mt-0">
        <h2 className="text-[13px] font-bold uppercase tracking-wide text-ink-subtle">{translateUI("타임라인")}</h2>
        <div className="flex items-center gap-1.5">
          {translateUI(slots?.timelineActions?.(date, items))}
          <Button variant="ghost" size="sm" onClick={() => persistOrder(sortByTime(items))}>
            <ArrowDownWideNarrow />{translateUI("시간순")}</Button>
        </div>
      </div>

      {loading && <div role="status" aria-busy="true" className="mt-4 h-20 animate-pulse rounded-xl bg-fill" />}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
          <ol className="relative mt-2 before:absolute before:bottom-8 before:left-[25px] before:top-10 before:w-[2px] before:rounded-full before:bg-gradient-to-b before:from-primary/40 before:via-sky/40 before:to-transparent">
            {translateUI(items.map((item) => {
            const marker = markerById(item.marker_id);
            return (<TimelineItem key={item.id} item={item} marker={marker} onOpen={() => openItem(item)} onEdit={() => {
                        setEditing(item);
                        setPendingMarkerId(null);
                        setSheetOpen(true);
                    }} badge={slots?.itemBadge?.(item, marker, date)} stop={stops.get(item.id) ?? null} aside={slots?.itemAside?.(item, date)} isNow={nowId === item.id}/>);
        }))}
          </ol>
        </SortableContext>
      </DndContext>

      {translateUI(unscheduled.length > 0 && (<section className="mt-4 rounded-2xl bg-brand-soft p-4">
          <p className="mb-2.5 text-sm font-bold">{translateUI("이 날 가기로 한 장소 ")}<span className="font-medium text-ink-muted">{translateUI("· 눌러서 일정에 추가")}</span></p>
          <div className="flex flex-wrap gap-2">
            {translateUI(unscheduled.map((m) => (<Chip key={m.id} onClick={() => quickAdd(m)}>
                <MapPin weight="fill" className="h-4 w-4" style={{ color: CATEGORY_META[m.category].color }}/>
                {translateUI(m.name)}
                <Plus className="h-4 w-4"/>
              </Chip>)))}
          </div>
        </section>))}

      <Button variant="outline" size="lg" className="mt-4 w-full border-dashed" onClick={() => {
            setEditing(null);
            setPendingMarkerId(null);
            setSheetOpen(true);
        }}>
        <Plus />{translateUI("일정 추가")}</Button>

      {translateUI(slots?.footer?.(date, items))}
      </div>
      </div>

      {mountItemSheet && <ScheduleItemSheet open={sheetOpen} onOpenChange={setSheetOpen} date={date} item={editing} suggestedTime={suggestedTime} onSave={saveItem} onDelete={deleteItem} pendingMarkerId={pendingMarkerId} onAddPlace={slots?.addPlace
            ? (category) => slots.addPlace!({
                category,
                date,
                onCreated: (m) => setPendingMarkerId(m.id),
            })
            : undefined} onCreatePoll={slots?.createPoll}/>}
    </div>);
}
