"use client";
import { useTranslation } from "@/components/i18n/language-provider";
import { useEffect, useState } from "react";
import { CalendarDays, Map as MapIcon, Navigation, Pencil, Trash2, User } from "@/components/icons";
import { googleMapsPlaceUrl } from "@/lib/google-maps";
import { toast } from "sonner";
import { BottomSheet } from "@/components/ui/sheet";
import { Badge } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import { useTrip } from "@/components/trip/trip-provider";
import { CategoryPicker } from "@/components/map/category-picker";
import { DateTagSelect } from "@/components/map/date-tag-select";
import { MarkerComments } from "@/components/map/marker-comments";
import { CATEGORY_META } from "@/lib/constants";
import { formatDate } from "@/lib/date";
import { createClient } from "@/lib/supabase/client";
import type { Marker, MarkerCategory } from "@/types/db";
export function directionsUrl(marker: Pick<Marker, "lat" | "lng" | "place_id" | "name">, mode: "transit" | "walking" | "driving" = "transit") {
    const params = new URLSearchParams({ api: "1", destination: `${marker.lat},${marker.lng}`, travelmode: mode });
    if (marker.place_id)
        params.set("destination_place_id", marker.place_id);
    return `https://www.google.com/maps/dir/?${params.toString()}`;
}
type Props = {
    marker: Marker | null;
    onClose: () => void;
    /** 앱 안에서 길찾기 */
    onDirections?: (marker: Marker) => void;
    children?: React.ReactNode;
    actions?: React.ReactNode;
};
export function MarkerSheet({ marker, onClose, onDirections, children, actions }: Props) {
    const translateUI = useTranslation();
    const { memberName, setMarkers } = useTrip();
    const [editing, setEditing] = useState(false);
    const [name, setName] = useState("");
    const [category, setCategory] = useState<MarkerCategory>("spot");
    const [dateTag, setDateTag] = useState<string | null>(null);
    const [memo, setMemo] = useState("");
    useEffect(() => {
        if (!marker)
            return;
        setEditing(false);
        setName(marker.name);
        setCategory(marker.category);
        setDateTag(marker.date_tag);
        setMemo(marker.memo ?? "");
    }, [marker]);
    if (!marker)
        return <BottomSheet open={false} onOpenChange={() => onClose()}>{translateUI(null)}</BottomSheet>;
    const meta = CATEGORY_META[marker.category] ?? CATEGORY_META.other;
    const supabase = createClient();
    const save = async () => {
        const patch = { name: name.trim() || marker.name, category, date_tag: dateTag, memo: memo.trim() || null };
        setMarkers((prev) => prev.map((m) => (m.id === marker.id ? { ...m, ...patch } : m)));
        const { error } = await supabase.from("markers").update(patch).eq("id", marker.id);
        if (error)
            toast.error(translateUI("수정하지 못했어요."));
        else
            toast.success(translateUI("수정했어요."));
        setEditing(false);
    };
    const remove = async () => {
        if (!window.confirm(translateUI(`'${marker.name}'을(를) 삭제할까요?`)))
            return;
        setMarkers((prev) => prev.filter((m) => m.id !== marker.id));
        onClose();
        const { error } = await supabase.from("markers").delete().eq("id", marker.id);
        if (error)
            toast.error(translateUI("삭제하지 못했어요."));
    };
    return (<BottomSheet open={Boolean(marker)} onOpenChange={(o) => !o && onClose()} title={marker.name} description={translateUI(marker.address ?? undefined)}>
      {editing ? (<div className="flex flex-col gap-4">
          <div>
            <Label htmlFor="edit-name">{translateUI("이름")}</Label>
            <Input id="edit-name" value={name} onChange={(e) => setName(e.target.value)}/>
          </div>
          <div>
            <Label>{translateUI("카테고리")}</Label>
            <CategoryPicker value={category} onChange={setCategory}/>
          </div>
          <div>
            <Label htmlFor="edit-date">{translateUI("날짜")}</Label>
            <DateTagSelect id="edit-date" value={dateTag} onChange={setDateTag}/>
          </div>
          <div>
            <Label htmlFor="edit-memo">{translateUI("메모")}</Label>
            <Textarea id="edit-memo" value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={500}/>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" onClick={() => setEditing(false)}>{translateUI("취소")}</Button>
            <Button onClick={save}>{translateUI("저장")}</Button>
          </div>
        </div>) : (<div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge color={meta.color}>
              <meta.icon weight="fill" className="h-3.5 w-3.5"/> {translateUI(meta.label)}
            </Badge>
            {translateUI(marker.date_tag && (<Badge>
                <CalendarDays className="h-3 w-3"/>
                {translateUI(formatDate(marker.date_tag))}
              </Badge>))}
            <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
              <User className="h-3 w-3"/>
              {translateUI(memberName(marker.created_by))}{translateUI("등록")}</span>
          </div>

          {marker.memo && <p className="whitespace-pre-wrap rounded-2xl bg-fill p-3.5 text-sm leading-relaxed">{marker.memo}</p>}

          <div className="grid grid-cols-2 gap-2">
            {translateUI(onDirections ? (<Button onClick={() => onDirections(marker)}>
                <Navigation weight="fill"/>{translateUI("길찾기")}</Button>) : (<Button asChild>
                <a href={directionsUrl(marker)} target="_blank" rel="noreferrer">
                  <Navigation weight="fill"/>{translateUI("길찾기")}</a>
              </Button>))}
            <Button asChild variant="soft">
              <a href={googleMapsPlaceUrl({ name: marker.name, lat: marker.lat, lng: marker.lng, placeId: marker.place_id })} target="_blank" rel="noreferrer">
                <MapIcon weight="fill"/>{translateUI("구글 지도")}</a>
            </Button>
            {translateUI(actions)}
          </div>

          {translateUI(children)}

          <MarkerComments markerId={marker.id}/>

          <div className="grid grid-cols-2 gap-2 border-t border-border/70 pt-4">
            <Button variant="ghost" className="bg-fill" onClick={() => setEditing(true)}>
              <Pencil />{translateUI("수정")}</Button>
            <Button variant="danger-soft" onClick={remove}>
              <Trash2 />{translateUI("삭제")}</Button>
          </div>
        </div>)}
    </BottomSheet>);
}
