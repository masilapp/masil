"use client";
import { useTranslation } from "@/components/i18n/language-provider";
/* eslint-disable @next/next/no-img-element */
import { useMemo, useRef, useState } from "react";
import { Camera, ImageSquare, Replay } from "@/components/icons";
import { toast } from "sonner";
import dynamic from "next/dynamic";
const PhotoViewer=dynamic(()=>import("@/components/album/photo-viewer").then(m=>m.PhotoViewer),{ssr:false});
import { ProgressRing } from "@/components/album/progress-ring";
import { useTrip } from "@/components/trip/trip-provider";
import { useTripPhotos } from "@/hooks/use-trip-photos";
import { MAX_FILES_PER_PICK, enqueuePhotos, retryUpload } from "@/lib/photo-upload";
/** 마커 시트의 사진 줄 (앨범과 같은 업로드 파이프라인 사용) */
export function MarkerPhotos({ markerId }: {
    markerId: string;
}) {
    const translateUI = useTranslation();
    const { trip, me } = useTrip();
    const { photos: ordered, uploads: queued, removeLocal, patchLocal } = useTripPhotos(trip.id, { markerId });
    const photos = useMemo(() => [...ordered].reverse(), [ordered]);
    const uploads = useMemo(() => queued.filter((u) => u.status !== "done"), [queued]);
    const [viewing, setViewing] = useState<number | null>(null);
    const input = useRef<HTMLInputElement>(null);
    const upload = (files: FileList | null) => {
        if (!files?.length)
            return;
        enqueuePhotos(files, { tripId: trip.id, userId: me.id, markerId });
        if (files.length > MAX_FILES_PER_PICK)
            toast(`한 번에 ${MAX_FILES_PER_PICK}장까지 올릴 수 있어요.`);
        if (input.current)
            input.current.value = "";
    };
    return (<section>
      <h3 className="mb-2 text-sm font-bold">{translateUI("우리 사진")}{translateUI(photos.length > 0 && <span className="text-primary tabular">{translateUI(photos.length)}</span>)}
      </h3>
      <div className="no-scrollbar -mx-5 flex gap-2 overflow-x-auto px-5">
        <button type="button" onClick={() => input.current?.click()} className="flex h-24 w-24 shrink-0 flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed border-light text-xs font-semibold text-primary transition-transform active:scale-95">
          <Camera className="h-5 w-5"/>{translateUI("사진 추가")}</button>
        {translateUI(uploads.map((u) => (<div key={u.id} className="relative h-24 w-24 shrink-0 overflow-hidden rounded-2xl bg-fill">
            {translateUI(u.previewUrl ? (<img src={u.previewUrl} alt="" className="h-full w-full object-cover"/>) : (<ImageSquare className="m-auto h-6 w-6 text-ink-subtle"/>))}
            <div className="absolute inset-0 flex items-center justify-center bg-black/35">
              {translateUI(u.status === "error" ? (<button type="button" aria-label={translateUI("다시 올리기")} onClick={() => retryUpload(u.id)} className="flex h-11 w-11 items-center justify-center rounded-full bg-white/90 text-ink">
                  <Replay className="h-5 w-5"/>
                </button>) : (<ProgressRing value={u.progress} size={32}/>))}
            </div>
          </div>)))}
        {translateUI(photos.map((p, i) => (<button key={p.id} type="button" onClick={() => setViewing(i)} className="h-24 w-24 shrink-0 overflow-hidden rounded-2xl bg-fill active:opacity-80">
            {translateUI(p.thumbUrl ? <img src={p.thumbUrl} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async"/> : null)}
          </button>)))}
      </div>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => upload(e.target.files)}/>

      {viewing!==null&&<PhotoViewer photos={photos} index={viewing} onClose={() => setViewing(null)} embedded onDeleted={removeLocal} onPatched={patchLocal}/>}
    </section>);
}
