"use client";
import { useTranslation } from "@/components/i18n/language-provider";
import { BottomSheet } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Map as MapIcon, Navigation, Plus } from "@/components/icons";
import { googleMapsPlaceUrl } from "@/lib/google-maps";
import { PlaceDetailsSection } from "@/components/map/place-details";
import type { FoundPlace } from "@/components/map/place-search";
export function SearchPlaceSheet({ place, onClose, onSave, onDirections, }: {
    place: FoundPlace | null;
    onClose: () => void;
    onSave: (p: FoundPlace) => void;
    onDirections: (p: FoundPlace) => void;
}) {
    const translateUI = useTranslation();
    return (<BottomSheet open={!!place} onOpenChange={(v) => {
            if (!v)
                onClose();
        }} title={translateUI(place?.name)} description={translateUI(place?.address ?? undefined)} footer={place && (<div className="grid grid-cols-2 gap-2">
            <Button onClick={() => onDirections(place)}>
              <Navigation />{translateUI("길찾기")}</Button>
            <Button variant="soft" onClick={() => onSave(place)}>
              <Plus />{translateUI("여행에 저장")}</Button>
            <Button asChild variant="outline" className="col-span-2">
              <a href={googleMapsPlaceUrl({ name: place.name, lat: place.lat, lng: place.lng, placeId: place.id })} target="_blank" rel="noreferrer">
                <MapIcon weight="fill"/>{translateUI("구글 지도에서 보기")}</a>
            </Button>
          </div>)}>
      {translateUI(place && <PlaceDetailsSection key={place.id} placeId={place.id}/>)}
    </BottomSheet>);
}
