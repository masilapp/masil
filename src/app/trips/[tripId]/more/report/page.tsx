"use client";
import { useTranslation } from "@/components/i18n/language-provider";
import { ActionBar } from "@/components/layout/action-bar";
/* eslint-disable @next/next/no-img-element */
import { DayStory } from "@/components/assistant/feature-tools";
import { useMemo, useRef, useState } from "react";
import { Download, FileText, Share2 } from "@/components/icons";
import { toast } from "sonner";
import { BrandMark } from "@/components/brand";
import { PageHeader, TabPage } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { UserAvatar } from "@/components/user-avatar";
import { DAY_COLORS, RouteSketch } from "@/components/report/route-sketch";
import { ReportDetail, type ReportDetailDay } from "@/components/report/report-detail";
import { useTrip } from "@/components/trip/trip-provider";
import { useExchangeRates } from "@/hooks/use-exchange-rates";
import { useTripCoverPhoto } from "@/hooks/use-trip-cover-photo";
import { useExpenses, useScheduleItems, useTransportSummaries } from "@/hooks/use-trip-data";
import { CATEGORY_META, CATEGORIES } from "@/lib/constants";
import { formatRange, tripDays } from "@/lib/date";
import { expenseKrw } from "@/lib/settlement";
import { saveReportPdf } from "@/lib/report-pdf";
import { distanceKm } from "@/lib/transport-passes";
import { cn } from "@/lib/utils";
import type { ExpenseCategory, Marker } from "@/types/db";
import { BRAND } from "@/lib/brand";
type Ratio = "feed" | "story";
function compactKrw(v: number) {
    if (v >= 10000)
        return `${(v / 10000).toLocaleString("ko-KR", { maximumFractionDigits: v >= 1000000 ? 0 : 1 })}만`;
    return Math.round(v).toLocaleString("ko-KR");
}
export default function ReportPage() {
    const translateUI = useTranslation();
    const { trip, members, markers } = useTrip();
    const { data: items } = useScheduleItems(trip.id);
    const { data: expenses } = useExpenses(trip.id);
    const { data: transport } = useTransportSummaries(trip.id);
    const photo = useTripCoverPhoto(trip.id);
    const { convert } = useExchangeRates();
    const [ratio, setRatio] = useState<Ratio>("feed");
    const [busy, setBusy] = useState(false);
    const cardRef = useRef<HTMLDivElement>(null);
    const detailRef = useRef<HTMLDivElement>(null);
    const [pdfOpen, setPdfOpen] = useState(false);
    const report = useMemo(() => {
        const markerById = new Map(markers.map((m) => [m.id, m]));
        const days = tripDays(trip.start_date, trip.end_date).map((date) => {
            const scheduled = items
                .filter((i) => i.date === date && i.marker_id && markerById.has(i.marker_id))
                .sort((a, b) => a.order_index - b.order_index)
                .map((i) => markerById.get(i.marker_id!)!);
            const route = scheduled.length ? scheduled : markers.filter((m) => m.date_tag === date);
            return { date, markers: route };
        });
        const routeKm = days.reduce((s, d) => s + d.markers.slice(1).reduce((a, m, i) => a + distanceKm(d.markers[i], m), 0), 0);
        const transitKm = transport.reduce((s, t) => s + (t.route_json?.legs ?? []).reduce((a, l) => a + l.distanceM / 1000, 0), 0);
        const totalKrw = expenses.reduce((s, e) => s + expenseKrw(e, (a, from) => convert(a, from, "KRW")), 0);
        const visited = new Set(days.flatMap((d) => d.markers.map((m) => m.id)));
        const byCategory = CATEGORIES.map((c) => ({
            c,
            n: markers.filter((m) => m.category === c).length,
        })).filter((x) => x.n > 0);
        const allDays = tripDays(trip.start_date, trip.end_date);
        const detailDays: ReportDetailDay[] = allDays.map((date, index) => {
            const entries = items
                .filter((i) => i.date === date)
                .sort((a, b) => a.order_index - b.order_index)
                .map((i) => {
                const m = i.marker_id ? markerById.get(i.marker_id) : undefined;
                return { id: i.id, time: i.time, name: m?.name ?? i.title?.trim() ?? "", category: m?.category ?? null, address: m?.address ?? null, memo: m?.memo ?? null };
            })
                .filter((e) => e.name);
            const fallback = days[index].markers.map((m) => ({ id: m.id, time: null, name: m.name, category: m.category, address: m.address, memo: m.memo }));
            return { date, index, entries: entries.length ? entries : fallback };
        }).filter((d) => d.entries.length > 0);
        const expenseSums = new Map<ExpenseCategory, number>();
        expenses.forEach((e) => expenseSums.set(e.category, (expenseSums.get(e.category) ?? 0) + expenseKrw(e, (a, from) => convert(a, from, "KRW"))));
        const byExpense = Array.from(expenseSums, ([category, krw]) => ({ category, krw })).filter((x) => x.krw > 0).sort((a, b) => b.krw - a.krw);
        return {
            detailDays,
            byExpense,
            days: days.filter((d) => d.markers.length > 0),
            km: transitKm || routeKm,
            totalKrw,
            visited: visited.size || markers.length,
            byCategory,
        };
    }, [markers, items, expenses, transport, trip.start_date, trip.end_date, convert]);
    const cover = photo?.url;
    const coverMarker: Marker | undefined = markers.find((m) => m.id === photo?.marker_id);
    const render = async () => {
        if (!cardRef.current)
            return null;
        const { toPng } = await import("html-to-image");
        return toPng(cardRef.current, {
            pixelRatio: 3,
            cacheBust: true,
            backgroundColor: "#1E1B4B",
        });
    };
    const download = async () => {
        setBusy(true);
        try {
            const url = await render();
            if (!url)
                return;
            const a = document.createElement("a");
            a.href = url;
            a.download = `masil-${trip.name}.png`;
            a.click();
        }
        catch {
            toast.error(translateUI("이미지를 만들지 못했어요."));
        }
        finally {
            setBusy(false);
        }
    };
    const downloadPdf = async () => {
        setBusy(true);
        setPdfOpen(true);
        try {
            // 상세 영역이 화면 밖에 그려질 때까지 한 프레임 기다린다
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            if (!cardRef.current)
                return;
            await saveReportPdf({ card: cardRef.current, detail: detailRef.current, fileName: `masil-${trip.name}.pdf` });
        }
        catch {
            toast.error(translateUI("PDF를 만들지 못했어요."));
        }
        finally {
            setPdfOpen(false);
            setBusy(false);
        }
    };
    const share = async () => {
        setBusy(true);
        try {
            const url = await render();
            if (!url)
                return;
            const blob = await (await fetch(url)).blob();
            const file = new File([blob], `masil-${trip.id.slice(0, 8)}.png`, {
                type: "image/png",
            });
            if (navigator.canShare?.({ files: [file] })) {
                await navigator.share({
                    files: [file],
                    title: trip.name,
                    text: translateUI(`${trip.name} 여행 리포트 · Masil`),
                });
            }
            else {
                await download();
            }
        }
        catch (e) {
            if ((e as Error)?.name !== "AbortError")
                toast.error(translateUI("공유하지 못했어요."));
        }
        finally {
            setBusy(false);
        }
    };
    return (<TabPage withAction>
      <PageHeader title={translateUI("여행 리포트")} back={`/trips/${trip.id}/more`}/>
      <div className="mb-3 flex gap-2 print:hidden">
        <Chip selected={ratio === "feed"} onClick={() => setRatio("feed")}>{translateUI("피드 4:5")}</Chip>
        <Chip selected={ratio === "story"} onClick={() => setRatio("story")}>{translateUI("스토리 9:16")}</Chip>
      </div>

      <div className="mx-auto w-full max-w-sm">
        <div ref={cardRef} className={cn("relative flex flex-col overflow-hidden rounded-3xl bg-gradient-to-b from-primary via-[#312E81] to-[#1E1B4B] p-6 text-white", ratio === "feed" ? "min-h-[480px]" : "min-h-[683px]")}>
          {translateUI(cover && (<>
              {/* 배경 이미지로 그려야 저장·공유 이미지에서도 가운데 기준으로 꽉 차게 잘린다 (img object-fit 은 일부 브라우저 캡처에서 무시됨) */}
              <div aria-hidden className="absolute inset-x-0 top-0 h-[62%] bg-cover bg-center bg-no-repeat" style={{ backgroundImage: `url("${cover}")` }}/>
              <div aria-hidden className="absolute inset-x-0 top-0 h-[62%] bg-gradient-to-b from-black/10 via-primary/40 to-primary"/>
            </>))}
          <div className="relative flex items-center gap-2">
            <BrandMark className="h-7 w-7"/>
            <span className="text-sm font-bold tracking-wide text-light">{BRAND}</span>
          </div>
          <div className={cn("relative mt-auto", cover ? "pt-24" : "pt-10")}>
            {translateUI(coverMarker && <p className="text-xs text-light">📸 {translateUI(coverMarker.name)}</p>)}
            <p className="mt-1 text-sm font-semibold text-light">{trip.destination ?? translateUI("우리의 여행")}</p>
            <h2 className="text-3xl font-bold leading-tight">{trip.name}</h2>
            <p className="mt-1 text-sm text-white/70">{translateUI(formatRange(trip.start_date, trip.end_date))}</p>
          </div>

          {translateUI(report.days.length > 0 && (<div className="relative mt-4 rounded-2xl bg-white/10 p-2">
              <RouteSketch days={report.days} height={ratio === "story" ? 220 : 120}/>
              <div className="mt-1 flex flex-wrap gap-x-2 px-1 text-[10px] text-white/70">
                {translateUI(report.days.map((d, i) => (<span key={d.date} className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full" style={{
                    backgroundColor: DAY_COLORS[i % DAY_COLORS.length],
                }}/>
                    Day {translateUI(tripDays(trip.start_date, trip.end_date).indexOf(d.date) + 1)}
                  </span>)))}
              </div>
            </div>))}

          <div className="relative mt-4 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-2xl bg-white/10 py-3">
              <p className="text-2xl font-bold">{translateUI(report.visited)}</p>
              <p className="text-[11px] text-white/70">{translateUI("방문 장소")}</p>
            </div>
            <div className="rounded-2xl bg-white/10 py-3">
              <p className="text-2xl font-bold">{translateUI(report.km.toFixed(report.km < 10 ? 1 : 0))}</p>
              <p className="text-[11px] text-white/70">{translateUI("이동 km")}</p>
            </div>
            <div className="rounded-2xl bg-white/10 py-3">
              <p className="text-lg font-bold leading-8">{translateUI(compactKrw(report.totalKrw))}</p>
              <p className="text-[11px] text-white/70">{translateUI("총 지출(원)")}</p>
            </div>
          </div>

          {translateUI(report.byCategory.length > 0 && (<div className="relative mt-3 flex flex-wrap gap-1.5">
              {translateUI(report.byCategory.map(({ c, n }) => (<span key={c} className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-semibold">
                  {translateUI(CATEGORY_META[c].label)} {translateUI(n)}
                </span>)))}
            </div>))}

          <div className="relative mt-4 flex items-center gap-2">
            <div className="flex -space-x-2">
              {translateUI(members.slice(0, 6).map((m) => (<UserAvatar key={m.user_id} id={m.user_id} name={m.profile?.display_name} size={28} className="ring-primary"/>)))}
            </div>
            <span className="text-xs text-white/70">{translateUI(members.length)}{translateUI("명이 함께 만든 여행 지도")}</span>
          </div>
        </div>
      </div>

      {pdfOpen && (<ReportDetail ref={detailRef} tripName={trip.name} destination={trip.destination} start={trip.start_date} end={trip.end_date} memberCount={members.length} days={report.detailDays} totalKrw={report.totalKrw} byExpense={report.byExpense}/>)}
      <DayStory />
      <ActionBar className="grid grid-cols-3">
        <Button size="lg" variant="outline" className="bg-white shadow-lg" onClick={download} disabled={busy}>
          <Download />{translateUI("저장")}</Button>
        <Button size="lg" variant="outline" className="bg-white shadow-lg" onClick={downloadPdf} disabled={busy}>
          <FileText />
          PDF
        </Button>
        <Button size="lg" className="shadow-lg" onClick={share} disabled={busy}>
          <Share2 />{translateUI("공유")}</Button>
      </ActionBar>
    </TabPage>);
}
