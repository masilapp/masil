"use client";
import { useTranslation } from "@/components/i18n/language-provider";
/* eslint-disable @next/next/no-img-element */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CheckCircle, ImageSquare, Replay, Warning, X } from "@/components/icons";
import { ProgressRing } from "@/components/album/progress-ring";
import { UserAvatar } from "@/components/user-avatar";
import { queuePhotoThumbnail, refreshSignedUrl, type TripPhoto } from "@/hooks/use-trip-photos";
import { dismissUpload, retryUpload, type UploadItem } from "@/lib/photo-upload";
import type { Profile } from "@/types/db";
import { cn } from "@/lib/utils";
const GAP = 4;
export type GridEntry = {
    kind: "photo";
    photo: TripPhoto;
} | {
    kind: "upload";
    upload: UploadItem;
};
function ratioOf(w?: number | null, h?: number | null) {
    if (!w || !h)
        return 1;
    return Math.max(0.5, Math.min(2.4, w / h));
}
type Placed = {
    entry: GridEntry;
    w: number;
    h: number;
};
/** 사진 비율을 살린 justified 레이아웃 */
function justify(entries: GridEntry[], width: number, target: number): Placed[][] {
    if (width <= 0)
        return [];
    const rows: Placed[][] = [];
    let row: {
        entry: GridEntry;
        r: number;
    }[] = [];
    let sum = 0;
    const flush = (height: number, full: boolean) => {
        const placed = row.map(({ entry, r }) => ({ entry, w: Math.floor(r * height), h: Math.round(height) }));
        if (full && placed.length) {
            const used = placed.reduce((a, p) => a + p.w, 0) + GAP * (placed.length - 1);
            placed[placed.length - 1].w += width - used;
        }
        rows.push(placed);
        row = [];
        sum = 0;
    };
    for (const entry of entries) {
        const r = entry.kind === "photo" ? ratioOf(entry.photo.width, entry.photo.height) : ratioOf(entry.upload.width, entry.upload.height);
        row.push({ entry, r });
        sum += r;
        const h = (width - GAP * (row.length - 1)) / sum;
        if (h <= target)
            flush(h, true);
    }
    if (row.length)
        flush(Math.min(target, (width - GAP * (row.length - 1)) / sum), false);
    return rows;
}
const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
function useWidth<T extends HTMLElement>() {
    const ref = useRef<T>(null);
    const [width, setWidth] = useState(0);
    useIsoLayoutEffect(() => {
        const el = ref.current;
        if (!el)
            return;
        setWidth(el.clientWidth);
        const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    return [ref, width] as const;
}
const thumbnailObservers = new Map<Element, (visible: boolean) => void>();
let thumbnailObserver: IntersectionObserver | undefined;

function observeThumbnail(element: Element, onVisibility: (visible: boolean) => void) {
    thumbnailObserver ??= new IntersectionObserver((entries) => {
        for (const entry of entries) thumbnailObservers.get(entry.target)?.(entry.isIntersecting);
    }, { rootMargin: "300px" });
    thumbnailObservers.set(element, onVisibility);
    thumbnailObserver.observe(element);
    return () => {
        thumbnailObservers.delete(element);
        thumbnailObserver?.unobserve(element);
        if (thumbnailObservers.size === 0) {
            thumbnailObserver?.disconnect();
            thumbnailObserver = undefined;
        }
    };
}

export function PhotoGrid({ entries, selection, showUploader, profileOf, onOpen, onToggle, onLongPress, targetHeight = 132, }: {
    entries: GridEntry[];
    /** null이면 일반 모드 */
    selection: Set<string> | null;
    showUploader?: boolean;
    profileOf: (userId: string) => Profile | null | undefined;
    onOpen: (photoId: string) => void;
    onToggle: (photoId: string) => void;
    onLongPress: (photoId: string) => void;
    targetHeight?: number;
}) {
    const translateUI = useTranslation();
    const [ref, width] = useWidth<HTMLDivElement>();
    const rows = useMemo(() => justify(entries, width, targetHeight), [entries, width, targetHeight]);
    return (<div ref={ref} className="flex flex-col" style={{ gap: GAP }}>
      {translateUI(rows.map((row, i) => (<div key={i} className="flex" style={{ gap: GAP }}>
          {translateUI(row.map(({ entry, w, h }) => entry.kind === "photo" ? (<PhotoTile key={entry.photo.id} photo={entry.photo} w={w} h={h} selecting={selection !== null} selected={selection?.has(entry.photo.id) ?? false} uploader={showUploader ? profileOf(entry.photo.user_id) : undefined} showUploader={showUploader} onOpen={onOpen} onToggle={onToggle} onLongPress={onLongPress}/>) : (<UploadTile key={entry.upload.id} item={entry.upload} w={w} h={h}/>)))}
        </div>)))}
    </div>);
}
const PhotoTile = memo(function PhotoTile({ photo, w, h, selecting, selected, uploader, showUploader, onOpen, onToggle, onLongPress, }: {
    photo: TripPhoto;
    w: number;
    h: number;
    selecting: boolean;
    selected: boolean;
    uploader?: Profile | null;
    showUploader?: boolean;
    onOpen: (id: string) => void;
    onToggle: (id: string) => void;
    onLongPress: (id: string) => void;
}) {
    const translateUI = useTranslation();
    const [loaded, setLoaded] = useState(false);
    const [failed, setFailed] = useState(false);
    const press = useRef<{
        x: number;
        y: number;
        t: ReturnType<typeof setTimeout>;
    } | null>(null);
    const fired = useRef(false);
    const resigned = useRef(false);
    const tile = useRef<HTMLButtonElement>(null);
    const path = photo.thumb_path ?? photo.path;
    useEffect(() => {
        const element = tile.current;
        if (!element) return;
        if (typeof IntersectionObserver === "undefined") {
            queuePhotoThumbnail(path);
            return;
        }
        let timer: ReturnType<typeof setInterval> | undefined;
        const unobserve = observeThumbnail(element, (visible) => {
            clearInterval(timer);
            if (!visible) return;
            queuePhotoThumbnail(path);
            timer = setInterval(() => queuePhotoThumbnail(path), 10 * 60 * 1000);
        });
        return () => {
            unobserve();
            clearInterval(timer);
        };
    }, [path]);
    useEffect(() => setFailed(false), [photo.thumbUrl]);
    const cancel = () => {
        if (press.current)
            clearTimeout(press.current.t);
        press.current = null;
    };
    return (<button ref={tile} type="button" aria-label={photo.caption ?? translateUI("사진")} aria-pressed={selecting ? selected : undefined} className="relative shrink-0 overflow-hidden rounded-[10px] bg-ink/[0.06] outline-none focus-visible:ring-2 focus-visible:ring-primary" style={{ width: w, height: h, WebkitTouchCallout: "none" }} onContextMenu={(e) => e.preventDefault()} onPointerDown={(e) => {
            fired.current = false;
            const t = setTimeout(() => {
                fired.current = true;
                navigator.vibrate?.(12);
                onLongPress(photo.id);
            }, 420);
            press.current = { x: e.clientX, y: e.clientY, t };
        }} onPointerMove={(e) => {
            if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 10)
                cancel();
        }} onPointerUp={cancel} onPointerCancel={cancel} onPointerLeave={cancel} onClick={() => {
            if (fired.current) {
                fired.current = false;
                return;
            }
            if (selecting)
                onToggle(photo.id);
            else
                onOpen(photo.id);
        }}>
      <div className={cn("absolute inset-0 transition-transform duration-200 ease-spring", selected && "scale-[0.86] overflow-hidden rounded-[8px]")}>
        {translateUI(photo.thumbUrl && !failed ? (<img src={photo.thumbUrl} alt="" loading="lazy" decoding="async" draggable={false} onLoad={() => setLoaded(true)} onError={() => {
                // 서명 URL 만료 등: 한 번만 다시 서명해 본다
                if (!resigned.current) {
                    resigned.current = true;
                    refreshSignedUrl(photo.thumb_path ?? photo.path);
                }
                else
                    setFailed(true);
            }} className={cn("h-full w-full object-cover transition-[opacity,transform] duration-500 ease-out", loaded ? "scale-100 opacity-100" : "scale-[1.03] opacity-0")}/>) : (<div className="flex h-full w-full items-center justify-center text-ink-subtle">
            <ImageSquare className="h-6 w-6"/>
          </div>))}
      </div>

      {translateUI(showUploader && !selecting && (<span className="absolute bottom-1.5 left-1.5">
          <UserAvatar id={photo.user_id} name={uploader?.display_name} src={uploader?.avatar_url} size={20} className="ring-[1.5px] ring-white/90 shadow-sm"/>
        </span>))}

      {translateUI(selecting && (<span className={cn("absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full transition-all duration-200 ease-spring", selected ? "scale-100 bg-white text-primary" : "border-2 border-white/90 bg-black/15")}>
          {translateUI(selected && <CheckCircle className="h-6 w-6"/>)}
        </span>))}
    </button>);
});
function UploadTile({ item, w, h }: {
    item: UploadItem;
    w: number;
    h: number;
}) {
    const translateUI = useTranslation();
    const failed = item.status === "error";
    const [broken, setBroken] = useState(false);
    return (<div className="relative shrink-0 overflow-hidden rounded-[10px] bg-ink/[0.08] animate-pop-in" style={{ width: w, height: h }}>
      {translateUI(item.previewUrl && !broken ? (<img src={item.previewUrl} alt="" onError={() => setBroken(true)} className="h-full w-full object-cover"/>) : (<div className="flex h-full w-full items-center justify-center text-ink-subtle">
          <ImageSquare className="h-6 w-6"/>
        </div>))}
      <div className={cn("absolute inset-0 flex items-center justify-center", failed ? "bg-black/55" : "bg-black/30")}>
        {translateUI(failed ? (<div className="flex items-center gap-1">
            <button type="button" aria-label={translateUI("다시 올리기")} onClick={() => retryUpload(item.id)} className="flex h-11 w-11 items-center justify-center rounded-full bg-white/90 text-ink active:scale-90">
              <Replay className="h-5 w-5"/>
            </button>
            <button type="button" aria-label={translateUI("업로드 취소")} onClick={() => dismissUpload(item.id)} className="flex h-11 w-11 items-center justify-center rounded-full text-white/90 active:scale-90">
              <X className="h-5 w-5"/>
            </button>
          </div>) : (<ProgressRing value={item.status === "queued" ? 0.02 : item.progress} size={34} stroke={3}/>))}
      </div>
      {translateUI(failed && (<span className="absolute bottom-1 left-1 right-1 flex items-center gap-1 truncate text-[10px] font-semibold text-white">
          <Warning className="h-3 w-3 shrink-0"/>
          <span className="truncate">{translateUI(item.error)}</span>
        </span>))}
    </div>);
}
