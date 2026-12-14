/** 구글 지도에서 장소를 연다. 폰에 구글 지도 앱이 있으면 앱으로 열린다 */
export function googleMapsPlaceUrl(place: { name?: string | null; lat: number; lng: number; placeId?: string | null }) {
    const params = new URLSearchParams({ api: "1" });
    if (place.placeId) {
        // 장소 ID가 있으면 그 장소 페이지(리뷰·사진·영업시간)가 바로 열린다. query는 필수라 이름을 함께 보낸다
        params.set("query", place.name || `${place.lat},${place.lng}`);
        params.set("query_place_id", place.placeId);
    }
    else {
        params.set("query", `${place.lat},${place.lng}`);
    }
    return `https://www.google.com/maps/search/?${params.toString()}`;
}
