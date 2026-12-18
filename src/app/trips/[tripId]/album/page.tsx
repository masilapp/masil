"use client";
import { useMountOnOpen } from "@/hooks/use-mount-on-open";
import { useTranslation } from "@/components/i18n/language-provider";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { format, parseISO } from "date-fns";
import { ko } from "date-fns/locale";
import { AnimatePresence, motion } from "framer-motion";
import { toast } from "sonner";
import { Camera, Images, MapPin, Sparkles } from "@/components/icons";
import { SelectionBar, UploadFab } from "@/components/album/album-actions";
import { PhotoGrid, type GridEntry } from "@/components/album/photo-grid";
import dynamic from "next/dynamic";
import { PageHeader, TabPage } from "@/components/layout/page-header";
import { useTrip } from "@/components/trip/trip-provider";
import { UserAvatar } from "@/components/user-avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { BottomSheet } from "@/components/ui/sheet";
import { useTripPhotos, type TripPhoto } from "@/hooks/use-trip-photos";
import { tripDays } from "@/lib/date";
import { MAX_FILES_PER_PICK, deletePhotos, enqueuePhotos } from "@/lib/photo-upload";
import { downloadPhotos, sharePhotos } from "@/lib/photo-share";
import { cn } from "@/lib/utils";
const PhotoViewer = dynamic(() => import("@/components/album/photo-viewer").then((m) => m.PhotoViewer), { ssr: false });

type Filter = "all" | "day" | "place" | "mine";
type Section = {
    key: string;
    title: string;
    sub?: string;
    markerId?: string;
    photos: TripPhoto[];
};
const FILTERS: {
    value: Filter;
    label: string;
}[] = [
    { value: "all", label: "전체" },
    { value: "day", label: "날짜별" },
    { value: "place", label: "장소별" },
    { value: "mine", label: "내 사진" },
];
const dayKeyOf = (p: TripPhoto) => format(new Date(p.time), "yyyy-MM-dd");
export default function AlbumPage() {
    const translateUI = useTranslation();
    const { trip, me, members, memberById, markers } = useTrip();
    const { photos, uploads, loading, removeLocal, patchLocal } = useTripPhotos(trip.id, { prefetchThumbnails: false });
    const [filter, setFilter] = useState<Filter>("all");
    const [day, setDay] = useState<string | null>(null);
    const [selection, setSelection] = useState<Set<string> | null>(null);
    const [viewerId, setViewerId] = useState<string | null>(null);
    const [busy, setBusy] = useState<"share" | "save" | "delete" | null>(null);
    const [confirmOpen, setConfirmOpen] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    const days = useMemo(() => tripDays(trip.start_date, trip.end_date), [trip.start_date, trip.end_date]);
    const dayLabel = useCallback((key: string) => {
        const i = days.indexOf(key);
        const sub = format(parseISO(key), "M.d (EEE)", { locale: ko });
        if (i >= 0)
            return { title: `Day ${i + 1}`, sub };
        return { title: key < days[0] ? "여행 전" : "여행 후", sub };
    }, [days]);
    const byDay = useMemo(() => {
        const map = new Map<string, TripPhoto[]>();
        photos.forEach((p) => {
            const k = dayKeyOf(p);
            const group = map.get(k);
            if (group) group.push(p);
            else map.set(k, [p]);
        });
        return map;
    }, [photos]);
    // 날짜별 필터를 고르면 사진이 있는 첫 날을 기본으로
    useEffect(() => {
        if (filter === "day" && (!day || !byDay.has(day)))
            setDay(Array.from(byDay.keys()).sort()[0] ?? null);
    }, [filter, day, byDay]);
    const sections = useMemo<Section[]>(() => {
        const groupByDay = (list: TripPhoto[]) => {
            const map = new Map<string, TripPhoto[]>();
            list.forEach((p) => {
                const k = dayKeyOf(p);
                const group = map.get(k);
                if (group) group.push(p);
                else map.set(k, [p]);
            });
            return Array.from(map.entries())
                .sort(([a], [b]) => (a < b ? -1 : 1))
                .map(([k, ps]) => ({ key: k, ...dayLabel(k), photos: ps }));
        };
        if (filter === "mine")
            return groupByDay(photos.filter((p) => p.user_id === me.id));
        if (filter === "day")
            return day && byDay.has(day) ? [{ key: day, ...dayLabel(day), photos: byDay.get(day)! }] : [];
        if (filter === "place") {
            const map = new Map<string, TripPhoto[]>();
            const markersById = new Map(markers.map((marker) => [marker.id, marker]));
            photos.forEach((p) => {
                const k = p.marker_id && markersById.has(p.marker_id) ? p.marker_id : "none";
                const group = map.get(k);
                if (group) group.push(p);
                else map.set(k, [p]);
            });
            return Array.from(map.entries())
                .map(([k, ps]) => {
                const m = markersById.get(k);
                return { key: k, title: m?.name ?? "장소 미지정", sub: m ? dayLabel(dayKeyOf(ps[0])).title : undefined, markerId: m?.id, photos: ps };
            })
                .sort((a, b) => (a.key === "none" ? 1 : b.key === "none" ? -1 : a.photos[0].time < b.photos[0].time ? -1 : 1));
        }
        return groupByDay(photos);
    }, [filter, photos, me.id, day, byDay, markers, dayLabel]);
    const visible = useMemo(() => sections.flatMap((s) => s.photos), [sections]);
    const viewerIndex = viewerId ? visible.findIndex((p) => p.id === viewerId) : -1;
    const mountViewer = useMountOnOpen(viewerIndex >= 0);
    const contributors = useMemo(() => {
        const ids = Array.from(new Set(photos.map((p) => p.user_id)));
        return ids.map((id) => ({ id, profile: memberById(id)?.profile ?? (id === me.id ? me : null) }));
    }, [photos, memberById, me]);
    const pending = useMemo(() => uploads.filter((u) => u.status !== "done"), [uploads]);
    const pendingEntries = useMemo<GridEntry[]>(() => pending.map((u) => ({ kind: "upload", upload: u })), [pending]);
    // 업로드 묶음이 끝나면 알려준다
    const wasBusy = useRef(false);
    useEffect(() => {
        const running = uploads.some((u) => u.status !== "done" && u.status !== "error");
        if (wasBusy.current && !running) {
            const done = uploads.filter((u) => u.status === "done").length;
            if (done)
                toast.success(translateUI(`사진 ${done}장을 올렸어요`));
        }
        wasBusy.current = running;
    }, [uploads, translateUI]);
    const pick = () => input.current?.click();
    const onFiles = (files: FileList | null) => {
        if (!files?.length)
            return;
        const { added } = enqueuePhotos(files, {
            tripId: trip.id,
            userId: me.id,
            autoLinkMarkers: markers.map((m) => ({ id: m.id, lat: m.lat, lng: m.lng })),
        });
        if (files.length > MAX_FILES_PER_PICK)
            toast(`한 번에 ${MAX_FILES_PER_PICK}장까지 올릴 수 있어서 ${added}장만 올려요.`);
        if (input.current)
            input.current.value = "";
    };
    const profileOf = useCallback((id: string) => memberById(id)?.profile ?? (id === me.id ? me : null), [memberById, me]);
    const openPhoto = useCallback((id: string) => setViewerId(id), []);
    const toggle = useCallback((id: string) => setSelection((prev) => {
        const next = new Set(prev ?? []);
        if (next.has(id))
            next.delete(id);
        else
            next.add(id);
        return next;
    }), []);
    const longPress = useCallback((id: string) => setSelection((prev) => new Set([...Array.from(prev ?? []), id])), []);
    const selected = useMemo(() => photos.filter((p) => selection?.has(p.id)), [photos, selection]);
    const selectedMine = selected.filter((p) => p.user_id === me.id);
    const shareSelected = async () => {
        setBusy("share");
        try {
            const r = await sharePhotos(selected);
            if (r === "downloaded")
                toast.success(translateUI(`사진 ${selected.length}장을 저장했어요`));
            if (r === "shared")
                setSelection(null);
        }
        catch {
            toast.error(translateUI("사진을 불러오지 못했어요."));
        }
        setBusy(null);
    };
    const downloadSelected = async () => {
        setBusy("save");
        try {
            await downloadPhotos(selected);
            toast.success(translateUI(`사진 ${selected.length}장을 저장했어요`));
            setSelection(null);
        }
        catch {
            toast.error(translateUI("사진을 불러오지 못했어요."));
        }
        setBusy(null);
    };
    const deleteSelected = async () => {
        setConfirmOpen(false);
        setBusy("delete");
        const ids = selectedMine.map((p) => p.id);
        try {
            await deletePhotos(selectedMine);
            removeLocal(ids);
            toast.success(translateUI(`사진 ${ids.length}장을 삭제했어요`));
            setSelection(null);
        }
        catch {
            toast.error(translateUI("삭제하지 못했어요."));
        }
        setBusy(null);
    };
    const selecting = selection !== null;
    const empty = !loading && photos.length === 0 && pending.length === 0;
    const multiMember = members.length > 1;
    return (<TabPage withAction wide>
      <PageHeader title={translateUI("앨범")} large subtitle={translateUI(photos.length > 0 ? (<span className="flex items-center gap-2">
              {translateUI(multiMember && (<span className="flex -space-x-1.5">
                  {translateUI(contributors.slice(0, 4).map((c) => (<UserAvatar key={c.id} id={c.id} name={c.profile?.display_name} src={c.profile?.avatar_url} size={22}/>)))}
                </span>))}
              <span className="tabular">{translateUI("사진")}{translateUI(photos.length)}{translateUI("장")}{translateUI(multiMember ? ` · ${contributors.length}명이 함께했어요` : "")}
              </span>
            </span>) : undefined)} right={photos.length > 0 ? (<Button variant={selecting ? "soft" : "ghost"} size="sm" onClick={() => setSelection(selecting ? null : new Set())}>
              {translateUI(selecting ? "완료" : "선택")}
            </Button>) : undefined}/>

      <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => onFiles(e.target.files)}/>

      {translateUI(loading && photos.length === 0 ? (<AlbumSkeleton />) : empty ? (<EmptyAlbum onPick={pick}/>) : (<>
          <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 pb-1 pt-2">
            {translateUI(FILTERS.map((f) => (<Chip key={f.value} size="sm" selected={filter === f.value} onClick={() => setFilter(f.value)}>
                {translateUI(f.label)}
              </Chip>)))}
          </div>

          <AnimatePresence initial={false}>
            {translateUI(filter === "day" && byDay.size > 0 && (<motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ type: "spring", stiffness: 400, damping: 36 }} className="-mx-4 overflow-hidden">
                <div className="no-scrollbar flex gap-2 overflow-x-auto px-4 pt-2">
                  {translateUI(Array.from(byDay.keys())
                    .sort()
                    .map((k) => {
                    const l = dayLabel(k);
                    const active = k === day;
                    return (<button key={k} type="button" onClick={() => setDay(k)} className={cn("flex min-h-[52px] shrink-0 flex-col items-start justify-center rounded-2xl px-3.5 text-left transition-all duration-200 ease-spring active:scale-95", active ? "bg-primary text-white shadow-[0_6px_16px_-6px_rgba(79,70,229,0.6)]" : "bg-white text-ink ring-1 ring-border")}>
                          <span className="text-[13px] font-bold">{translateUI(l.title)}</span>
                          <span className={cn("text-[11px] tabular", active ? "text-white/75" : "text-ink-muted")}>
                            {translateUI(l.sub)} · {translateUI(byDay.get(k)!.length)}
                          </span>
                        </button>);
                }))}
                </div>
              </motion.div>))}
          </AnimatePresence>

          {translateUI(pendingEntries.length > 0 && (<section className="mt-4">
              <SectionHeader title={translateUI("올리는 중")} right={`${pending.length}장`}/>
              <PhotoGrid entries={pendingEntries} selection={null} profileOf={profileOf} onOpen={openPhoto} onToggle={toggle} onLongPress={longPress} targetHeight={110}/>
            </section>))}

          {translateUI(sections.length === 0 && pending.length === 0 && (<p className="py-16 text-center text-sm text-ink-muted">{translateUI(filter === "mine" ? "아직 내가 올린 사진이 없어요." : "사진이 없어요.")}</p>))}

          {translateUI(sections.map((s) => (<section key={s.key} className="mt-2">
              <SectionHeader title={translateUI(s.title)} sub={s.sub} icon={filter === "place" ? <MapPin weight={s.markerId ? "fill" : "regular"} className={cn("h-4 w-4", s.markerId ? "text-accent" : "text-ink-subtle")}/> : undefined} right={selecting ? (<SelectAll photos={s.photos} selection={selection} onChange={setSelection}/>) : (`${s.photos.length}장`)}/>
              <PhotoGrid entries={s.photos.map((p) => ({ kind: "photo", photo: p }))} selection={selection} showUploader={multiMember} profileOf={profileOf} onOpen={openPhoto} onToggle={toggle} onLongPress={longPress}/>
            </section>)))}
        </>))}

      <UploadFab tripId={trip.id} uploads={uploads} onPick={pick} hidden={selecting || empty}/>
      <SelectionBar open={selecting} count={selected.length} canDelete={selectedMine.length > 0} busy={busy} onShare={shareSelected} onDownload={downloadSelected} onDelete={() => setConfirmOpen(true)} onCancel={() => setSelection(null)}/>

      <BottomSheet open={confirmOpen} onOpenChange={setConfirmOpen} title={translateUI(`사진 ${selectedMine.length}장을 삭제할까요?`)} description={translateUI(selectedMine.length < selected.length
            ? `다른 사람이 올린 ${selected.length - selectedMine.length}장은 삭제할 수 없어서 제외돼요.`
            : "삭제하면 모든 멤버의 앨범에서 사라져요.")} footer={<div className="flex gap-2">
            <Button variant="outline" className="flex-1" onClick={() => setConfirmOpen(false)}>{translateUI("취소")}</Button>
            <Button variant="danger" className="flex-1" onClick={deleteSelected}>{translateUI("삭제")}</Button>
          </div>}>
        {translateUI(null)}
      </BottomSheet>

      {mountViewer && <PhotoViewer photos={visible} index={viewerIndex >= 0 ? viewerIndex : null} onClose={() => setViewerId(null)} onIndexChange={(i) => visible[i] && setViewerId(visible[i].id)} onDeleted={removeLocal} onPatched={patchLocal}/>}
    </TabPage>);
}
function SectionHeader({ title, sub, right, icon }: {
    title: string;
    sub?: string;
    right?: React.ReactNode;
    icon?: React.ReactNode;
}) {
    const translateUI = useTranslation();
    return (<div className="glass sticky top-[calc(env(safe-area-inset-top)+3.5rem)] z-10 -mx-4 mb-1 flex min-h-[44px] items-center gap-2 px-5 py-2">
      {translateUI(icon)}
      <h2 className="truncate text-[15px] font-bold tracking-tight">{translateUI(title)}</h2>
      {translateUI(sub && <span className="shrink-0 text-[13px] font-medium text-ink-muted tabular">{translateUI(sub)}</span>)}
      <span className="ml-auto shrink-0 text-[13px] font-semibold text-ink-subtle tabular">{translateUI(right)}</span>
    </div>);
}
function SelectAll({ photos, selection, onChange }: {
    photos: TripPhoto[];
    selection: Set<string> | null;
    onChange: (s: Set<string>) => void;
}) {
    const translateUI = useTranslation();
    const all = photos.every((p) => selection?.has(p.id));
    return (<button type="button" onClick={() => {
            const next = new Set(selection ?? []);
            photos.forEach((p) => (all ? next.delete(p.id) : next.add(p.id)));
            onChange(next);
        }} className="-my-2 h-11 px-1 text-[13px] font-semibold text-primary">
      {translateUI(all ? "선택 해제" : "모두 선택")}
    </button>);
}
function AlbumSkeleton() {
    const translateUI = useTranslation();
    return (<div className="mt-4 flex flex-col gap-1">
      <Skeleton className="mb-2 h-5 w-32"/>
      {translateUI([0, 1, 2].map((r) => (<div key={r} className="flex gap-1">
          <Skeleton className="h-32 flex-[3] rounded-[10px]"/>
          <Skeleton className="h-32 flex-[2] rounded-[10px]"/>
          <Skeleton className="h-32 flex-[2] rounded-[10px]"/>
        </div>)))}
    </div>);
}
function EmptyAlbum({ onPick }: {
    onPick: () => void;
}) {
    const translateUI = useTranslation();
    const tiles = [
        { rotate: -10, x: -64, y: 10, cls: "bg-gradient-to-br from-sky to-primary" },
        { rotate: 8, x: 64, y: 14, cls: "bg-gradient-to-br from-accent to-warning" },
        { rotate: -2, x: 0, y: -6, cls: "bg-brand" },
    ];
    return (<div className="mt-4 overflow-hidden rounded-3xl bg-white px-6 pb-8 pt-10 text-center shadow-card">
      <div className="relative mx-auto mb-8 h-32 w-56">
        {translateUI(tiles.map((t, i) => (<motion.div key={i} initial={{ opacity: 0, y: 24, rotate: 0 }} animate={{ opacity: 1, y: t.y, rotate: t.rotate }} transition={{ type: "spring", stiffness: 260, damping: 20, delay: 0.08 * i }} className="absolute left-1/2 top-1/2 -ml-12 -mt-14 h-28 w-24 rounded-2xl bg-white p-1.5 shadow-float" style={{ x: t.x }}>
            <div className={cn("flex h-full w-full items-end justify-start rounded-xl p-2 text-white/90", t.cls)}>
              {translateUI(i === 2 ? <Images weight="duotone" className="h-7 w-7"/> : i === 1 ? <MapPin weight="fill" className="h-5 w-5"/> : <Sparkles className="h-5 w-5"/>)}
            </div>
          </motion.div>)))}
      </div>
      <p className="text-xl font-extrabold tracking-tight">{translateUI("함께 찍은 사진을 한곳에")}</p>
      <p className="mx-auto mt-2 max-w-[260px] text-sm leading-relaxed text-ink-muted">{translateUI("올린 사진은 날짜별로 정리되고, 찍은 장소가 지도에 있으면 자동으로 연결돼요.")}</p>
      <Button variant="brand" size="lg" className="mt-6 w-full" onClick={onPick}>
        <Camera weight="fill"/>{translateUI("첫 사진 올리기")}</Button>
      <p className="mt-3 text-xs text-ink-subtle">{translateUI("한 번에 최대 ")}{translateUI(MAX_FILES_PER_PICK)}{translateUI("장까지 올릴 수 있어요")}</p>
    </div>);
}
