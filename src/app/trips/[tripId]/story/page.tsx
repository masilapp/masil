"use client";
import { useTranslation } from "@/components/i18n/language-provider";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { MapsProvider, hasMapsKey } from "@/components/map/maps-provider";
import { RouteStory } from "@/components/story/route-story";
function StoryInner() {
    const params = useSearchParams();
    return <RouteStory initialScope={params.get("date")}/>;
}
export default function StoryPage() {
    const translateUI = useTranslation();
    if (!hasMapsKey) {
        return <main className="flex h-dvh items-center justify-center bg-night px-6 text-center text-sm text-white/70">{translateUI("Google Maps 키가 설정되면 루트 재생을 볼 수 있어요.")}</main>;
    }
    return (<MapsProvider>
      <Suspense fallback={<main className="h-dvh bg-night"/>}>
        <StoryInner />
      </Suspense>
    </MapsProvider>);
}
