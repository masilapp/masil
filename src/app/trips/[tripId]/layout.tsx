import { translateServer as translateUI } from "@/lib/i18n/server";
import { notFound, redirect } from "next/navigation";
import { BottomNav, NavShell } from "@/components/layout/bottom-nav";
import { LocationSharingProvider } from "@/components/location/location-provider";
import { NotificationScheduler } from "@/components/notifications/notification-scheduler";
import { OfflineBanner } from "@/components/offline/offline-banner";
import { TripProvider } from "@/components/trip/trip-provider";
import { createClient } from "@/lib/supabase/server";
import type { Profile, Trip, TripMember } from "@/types/db";
export const dynamic = "force-dynamic";
export default async function TripLayout({ children, params }: {
    children: React.ReactNode;
    params: {
        tripId: string;
    };
}) {
    const supabase = createClient();
    const { data: auth } = await supabase.auth.getClaims();
    const claims = auth?.claims;
    if (!claims?.sub)
        redirect(`/login?next=/trips/${params.tripId}/map`);
    const meta = (claims.user_metadata ?? {}) as {
        full_name?: string;
        name?: string;
        avatar_url?: string;
        picture?: string;
    };
    const user = { id: claims.sub, email: (claims.email as string | undefined) ?? null };
    const [{ data: trip }, { data: memberRows }] = await Promise.all([
        supabase.from("trips").select("*").eq("id", params.tripId).maybeSingle(),
        supabase.from("trip_members").select("*").eq("trip_id", params.tripId).order("joined_at"),
    ]);
    if (!trip)
        notFound();
    const members = (memberRows ?? []) as TripMember[];
    if (!members.some((m) => m.user_id === user.id))
        redirect(`/join/${trip.invite_code}`);
    const { data: profiles } = await supabase
        .from("profiles")
        .select("*")
        .in("id", members.map((m) => m.user_id));
    const withProfiles = members.map((m) => ({ ...m, profile: (profiles as Profile[] | null)?.find((p) => p.id === m.user_id) ?? null }));
    const me: Profile = withProfiles.find((m) => m.user_id === user.id)?.profile ?? {
        id: user.id,
        display_name: meta.full_name ?? meta.name ?? user.email?.split("@")[0] ?? "나",
        avatar_url: meta.avatar_url ?? meta.picture ?? null,
        email: user.email,
    };
    return (<TripProvider initialTrip={trip as Trip} me={me} initialMembers={withProfiles}>
      <LocationSharingProvider>
        <OfflineBanner />
        <NotificationScheduler />
        <NavShell>{translateUI(children)}</NavShell>
        <BottomNav tripId={params.tripId}/>
      </LocationSharingProvider>
    </TripProvider>);
}
