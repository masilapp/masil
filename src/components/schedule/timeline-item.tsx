"use client";
import { useTranslation } from "@/components/i18n/language-provider";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ExternalLink, GripVertical, Map as MapIcon, Pencil, Search, Star } from "@/components/icons";
import { googleMapsPlaceUrl } from "@/lib/google-maps";
import { CATEGORY_META } from "@/lib/constants";
import { hhmm } from "@/lib/datetime";
import { isMeal, SCHEDULE_META } from "@/lib/schedule";
import { cn } from "@/lib/utils";
import type { Marker, ScheduleItem } from "@/types/db";
type Props = {
    item: ScheduleItem;
    marker?: Marker | null;
    onOpen: () => void;
    onEdit?: () => void;
    badge?: React.ReactNode;
    /** 오늘 동선상의 순번 (장소가 연결된 항목만) */
    stop?: number | null;
    /** 시간 옆에 붙는 보조 정보 (예: 그 시각 날씨) */
    aside?: React.ReactNode;
    isNow?: boolean;
};
export function TimelineItem({ item, marker, onOpen, onEdit, badge, stop, aside, isNow }: Props) {
    const translateUI = useTranslation();
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
    const meta = SCHEDULE_META[item.type];
    const meal = isMeal(item.type);
    const title = item.title || marker?.name;
    const catMeta = marker ? CATEGORY_META[marker.category] : null;
    const color = catMeta?.color ?? meta.color;
    const Icon = item.type === "spot" && catMeta ? catMeta.icon : meta.icon;
    const empty = meal && !title;
    return (<li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn("relative flex gap-3", isDragging && "z-10")}>
      <div className="flex w-[52px] shrink-0 flex-col items-center pt-3.5">
        <span className={cn("text-[13px] font-bold tabular", item.time ? "text-ink" : "text-ink-subtle")}>{translateUI(hhmm(item.time) ?? "--:--")}</span>
        <span className={cn("relative z-[1] mt-2 flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-extrabold text-white ring-[3px] ring-background", empty && "bg-white text-ink-subtle ring-1 ring-border")} style={empty ? undefined : { backgroundColor: color }}>
          {translateUI(stop ? stop : <Icon weight="fill" className="h-3 w-3"/>)}
          {translateUI(isNow && <span className="absolute inset-0 animate-pulse-ring rounded-full" style={{ backgroundColor: color }}/>)}
        </span>
        {translateUI(aside && <div className="mt-1.5">{translateUI(aside)}</div>)}
      </div>
      <div className={cn("mb-3 flex min-h-[68px] flex-1 items-stretch overflow-hidden rounded-2xl bg-white shadow-card transition-shadow", empty && "border border-dashed border-ink/15 bg-white/50 shadow-none", isDragging && "scale-[1.02] shadow-float", isNow && "ring-2 ring-primary/30")}>
        <button type="button" onClick={onOpen} className="min-w-0 flex-1 px-4 py-3 text-left transition-colors active:bg-fill">
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 whitespace-nowrap text-xs font-semibold" style={{ color }}>
            <Icon weight="fill" className="h-3.5 w-3.5"/>
            {translateUI(item.type === "spot" && catMeta ? catMeta.label : meta.label)}
            {translateUI(item.tabelog_score != null && (<span className="inline-flex items-center gap-0.5 text-warning">
                <Star weight="fill" className="h-3 w-3"/>
                {translateUI(item.tabelog_score.toFixed(2))}
              </span>))}
          </p>
          {translateUI(title ? (<p className="mt-0.5 truncate text-[16px] font-bold tracking-tight">{translateUI(title)}</p>) : (<p className="mt-0.5 inline-flex items-center gap-1 text-sm font-semibold text-primary">
              <Search className="h-4 w-4"/>{translateUI("식당 찾기")}</p>))}
          {translateUI((item.tabelog_budget || badge) && (<div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {translateUI(item.tabelog_budget && <span className="rounded-full bg-fill px-2 py-0.5 text-[11px] font-semibold text-ink-muted">{translateUI(item.tabelog_budget)}</span>)}
              {translateUI(badge)}
            </div>))}
        </button>
        {translateUI(item.tabelog_url && (<a href={item.tabelog_url} target="_blank" rel="noreferrer" className="flex w-14 shrink-0 flex-col items-center justify-center gap-0.5 border-l border-border/70 text-[11px] font-bold text-primary">
            <ExternalLink className="h-4 w-4"/>{translateUI("예약")}</a>))}
        {translateUI(marker && (<a href={googleMapsPlaceUrl({ name: marker.name, lat: marker.lat, lng: marker.lng, placeId: marker.place_id })} target="_blank" rel="noreferrer" aria-label={translateUI("구글 지도에서 보기")} className="flex w-10 shrink-0 items-center justify-center text-ink-subtle active:text-primary">
            <MapIcon className="h-[18px] w-[18px]"/>
          </a>))}
        {translateUI(onEdit && (<button type="button" aria-label={translateUI("편집")} onClick={onEdit} className="flex w-10 shrink-0 items-center justify-center text-ink-subtle active:text-ink">
            <Pencil className="h-4 w-4"/>
          </button>))}
        <button type="button" aria-label={translateUI("순서 변경")} className="flex w-9 shrink-0 touch-none items-center justify-center text-ink/20 active:text-ink-muted" {...attributes} {...listeners}>
          <GripVertical className="h-5 w-5"/>
        </button>
      </div>
    </li>);
}
