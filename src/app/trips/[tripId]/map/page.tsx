"use client";
import { useMountOnOpen } from "@/hooks/use-mount-on-open";
import { useTranslation } from "@/components/i18n/language-provider";
import type { FoundPlace } from "@/components/map/place-search";
import type { AddPlacePreset } from "@/components/map/add-place-sheet";
import type { DirectionsTarget } from "@/components/map/directions-panel";
import { guessCategory } from "@/lib/place-category";
import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { regionAt, savedRegionFile } from "@/lib/offline-map";
import Link from "next/link";
import { useMap } from "@vis.gl/react-google-maps";
import { Sparkles, Vote } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { MapsProvider, hasMapsKey } from "@/components/map/maps-provider";
import { TripMap } from "@/components/map/trip-map";
import { MarkerListView } from "@/components/map/marker-list-view";
import { LocationOverlay, MeetingPinButton } from "@/components/location/location-layer";
import { pollForMarkerUrl } from "@/components/polls/poll-links";
import { useTrip } from "@/components/trip/trip-provider";
import { useOnline } from "@/hooks/use-online";
import { WeatherChip } from "@/components/weather/weather-chip";
type NearbyTarget = {
    center: {
        lat: number;
        lng: number;
    };
    name?: string;
} | null;
const SearchPlaceSheet = dynamic(() => import("@/components/map/search-place-sheet").then((m) => m.SearchPlaceSheet), { ssr: false });
const MarkerPhotos = dynamic(() => import("@/components/map/marker-photos").then((m) => m.MarkerPhotos), { ssr: false });
const NearbySheet = dynamic(() => import("@/components/map/nearby-sheet").then((m) => m.NearbySheet), { ssr: false });
const PlaceDetailsSection = dynamic(() => import("@/components/map/place-details").then((m) => m.PlaceDetailsSection), { ssr: false });
const LegToMarkerButton = dynamic(() => import("@/components/transport/leg-to-marker").then((m) => m.LegToMarkerButton), { ssr: false });
const PhotoMarkersLayer = dynamic(() => import("@/components/album/photo-markers-layer").then((m) => m.PhotoMarkersLayer), { ssr: false });
const OfflineMap = dynamic(() => import("@/components/map/offline-map"), { ssr: false });
/** 오프라인: 미리 받아 둔 지역 지도가 있으면 지도로, 없으면 장소 목록으로 */
function OfflineScreen() {
    const { trip } = useTrip();
    const region = regionAt(trip.dest_lat, trip.dest_lng);
    const [file, setFile] = useState<File | null | undefined>(undefined);
    useEffect(() => {
        let alive = true;
        if (!region) {
            setFile(null);
            return;
        }
        savedRegionFile(region).then((f) => alive && setFile(f));
        return () => {
            alive = false;
        };
    }, [region]);
    if (file === undefined)
        return <div className="fixed-screen animate-pulse bg-[#f4f4f1]"/>;
    if (!file || !region)
        return <MarkerListView notice="오프라인 상태라 지도 대신 저장된 장소 목록을 보여드려요. 지도 스타일 · 레이어에서 오프라인 지도를 미리 받아 두면 지도로 볼 수 있어요."/>;
    return <OfflineMap region={region} file={file}/>;
}
function MapScreen() {
    const translateUI = useTranslation();
    const { trip } = useTrip();
    const map = useMap();
    const [directionTarget, setDirectionTarget] = useState<DirectionsTarget | null>(null);
    const [nearbyDetail, setNearbyDetail] = useState<FoundPlace | null>(null);
    const [addPreset, setAddPreset] = useState<AddPlacePreset | null>(null);
    const [nearby, setNearby] = useState<NearbyTarget>(null);
    const mountNearby = useMountOnOpen(Boolean(nearby));
    const mountNearbyDetail = useMountOnOpen(Boolean(nearbyDetail));
    const [photosVisible, setPhotosVisible] = useState(true);
    const [locationsVisible, setLocationsVisible] = useState(true);
    return (<>
      <TripMap directionTarget={directionTarget} onDirectionConsumed={() => setDirectionTarget(null)} addPreset={addPreset} onAddPresetConsumed={() => setAddPreset(null)} extensions={{
            topRight: <WeatherChip />,
            overlay: (<>
              {translateUI(locationsVisible && <LocationOverlay />)}
              {translateUI(photosVisible && <PhotoMarkersLayer />)}
            </>),
            layers: [
                {
                    key: "photos",
                    label: "여행 사진",
                    visible: photosVisible,
                    onChange: setPhotosVisible,
                },
                {
                    key: "locations",
                    label: "멤버 위치 · 합류 핀",
                    visible: locationsVisible,
                    onChange: setLocationsVisible,
                },
            ],
            floating: (<>
              <MeetingPinButton />
              <button type="button" className="glass press flex h-12 items-center gap-1.5 rounded-full px-4 text-[13px] font-bold shadow-float ring-1 ring-black/5" onClick={() => {
                    const c = map?.getCenter();
                    if (c)
                        setNearby({ center: { lat: c.lat(), lng: c.lng() } });
                }}>
                <Sparkles className="h-[18px] w-[18px] text-accent"/>{translateUI("근처 추천")}</button>
            </>),
            markerSheetChildren: (marker) => (<>
              <PlaceDetailsSection placeId={marker.place_id}/>
              <MarkerPhotos markerId={marker.id}/>
            </>),
            markerSheetActions: (marker) => (<>
              <LegToMarkerButton marker={marker}/>
              <Button asChild variant="soft">
                <Link href={pollForMarkerUrl(trip.id, marker.id)}>
                  <Vote />{translateUI("투표에 올리기")}</Link>
              </Button>
              <Button variant="soft" onClick={() => setNearby({
                    center: { lat: marker.lat, lng: marker.lng },
                    name: marker.name,
                })}>
                <Sparkles />{translateUI("근처 추천")}</Button>
            </>),
        }}/>
      {mountNearby && <NearbySheet onDetails={setNearbyDetail} open={Boolean(nearby)} onOpenChange={(o) => !o && setNearby(null)} center={nearby?.center ?? null} centerName={nearby?.name}/>}
      {mountNearbyDetail && <SearchPlaceSheet place={nearbyDetail} onClose={() => setNearbyDetail(null)} onSave={(p) => {
            setNearbyDetail(null);
            setAddPreset({ name: p.name, address: p.address, lat: p.lat, lng: p.lng, placeId: p.id, category: guessCategory(p.types) });
        }} onDirections={(p) => {
            setNearbyDetail(null);
            setDirectionTarget({ name: p.name, lat: p.lat, lng: p.lng, placeId: p.id });
        }}/>}
    </>);
}
export default function MapPage() {
    const online = useOnline();
    // 지도는 브라우저에서만 그려지므로 서버에서는 화면을 미리 만들지 않는다 (HTML 응답이 0.3~0.5초 빨라진다)
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    if (!mounted)
        return <div className="map-screen bg-[#f4f4f1]"/>;
    if (!hasMapsKey)
        return <MarkerListView notice="Google Maps API 키가 설정되지 않아 장소 목록으로 보여드려요."/>;
    if (!online)
        return <OfflineScreen />;
    return (<MapsProvider>
      <MapScreen />
    </MapsProvider>);
}
