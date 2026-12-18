"use client";

import { APIProvider } from "@vis.gl/react-google-maps";
import { useLanguage, useTranslation } from "@/components/i18n/language-provider";
import { GOOGLE_MAPS_API_KEY } from "@/lib/env";

export function MapsProvider({ children }: {
    children: React.ReactNode;
}) {
    const translateUI = useTranslation();
    const { language } = useLanguage();
    return (<APIProvider apiKey={GOOGLE_MAPS_API_KEY} language={language} region="KR" libraries={["places", "marker", "geometry"]}>
      {translateUI(children)}
    </APIProvider>);
}
export const hasMapsKey = Boolean(GOOGLE_MAPS_API_KEY);
