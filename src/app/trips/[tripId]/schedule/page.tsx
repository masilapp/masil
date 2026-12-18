"use client";
import { useMountOnOpen } from "@/hooks/use-mount-on-open";
import { useTranslation } from "@/components/i18n/language-provider";
import { useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { AutoPlanButton } from "@/components/assistant/feature-tools";
import { Play } from "@/components/icons";
import { TabPage } from "@/components/layout/page-header";
import { TravelTipCard } from "@/components/tips/travel-tip-card";
import type { AddPlacePreset } from "@/components/map/add-place-sheet";
import { MapsProvider, hasMapsKey } from "@/components/map/maps-provider";
import { ScheduleView, type ScheduleSlots } from "@/components/schedule/schedule-view";
import { pollForMealUrl } from "@/components/polls/poll-links";
import { useTrip } from "@/components/trip/trip-provider";
import { OpenStatusBadge } from "@/components/schedule/open-status-badge";
import { TransportSummaryCard } from "@/components/transport/transport-summary";
import { DayWeatherMini, ItemWeatherHint, ScheduleWeather } from "@/components/weather/day-weather";
import type { Marker } from "@/types/db";
const AddPlaceSheet = dynamic(() => import("@/components/map/add-place-sheet").then((m) => m.AddPlaceSheet), { ssr: false });

function useBaseSlots(): ScheduleSlots {
    const translateUI=useTranslation();
    const router = useRouter();
    const { trip } = useTrip();
    return {
        header: (date) => <><TravelTipCard className="mb-3"/><ScheduleWeather date={date}/></>,
        dayExtra: (date) => <DayWeatherMini date={date}/>,
        itemAside: (item, date) => <ItemWeatherHint item={item} date={date}/>,
        footer: (date, items) => <TransportSummaryCard date={date} items={items}/>,
        timelineActions: (date, items) => (<div className="flex flex-wrap gap-2">
        <AutoPlanButton date={date}/>
        {items.filter((i) => i.marker_id).length > 1 ? (<Link href={`/trips/${trip.id}/story?date=${date}`} className="press inline-flex h-9 items-center gap-1.5 rounded-full bg-night pl-1 pr-3 text-[13px] font-bold text-white shadow-[0_6px_16px_-6px_rgba(7,11,24,0.6)]">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand">
              <Play className="h-3 w-3"/>
            </span>
            {translateUI("루트 재생")}
          </Link>) : null}
      </div>),
        createPoll: (item) => router.push(pollForMealUrl(trip.id, item)),
    };
}
function ScheduleWithMaps() {
    const baseSlots = useBaseSlots();
    const [preset, setPreset] = useState<AddPlacePreset | null>(null);
    const [open, setOpen] = useState(false);
    const mountAddSheet = useMountOnOpen(open);
    const callback = useRef<((m: Marker) => void) | null>(null);
    const slots: ScheduleSlots = {
        ...baseSlots,
        itemBadge: (item, marker, date) => <OpenStatusBadge item={item} marker={marker} date={date}/>,
        addPlace: ({ category, date, onCreated }) => {
            callback.current = onCreated;
            setPreset({ category, dateTag: date });
            setOpen(true);
        },
    };
    return (<>
      <ScheduleView slots={slots}/>
      {mountAddSheet && <AddPlaceSheet open={open} onOpenChange={setOpen} preset={preset} onCreated={(m) => callback.current?.(m)}/>}
    </>);
}
function ScheduleWithoutMaps() {
    return <ScheduleView slots={useBaseSlots()}/>;
}
export default function SchedulePage() {
    const translateUI = useTranslation();
    return (<TabPage wide>
      {translateUI(hasMapsKey ? (<MapsProvider>
          <ScheduleWithMaps />
        </MapsProvider>) : (<ScheduleWithoutMaps />))}
    </TabPage>);
}
