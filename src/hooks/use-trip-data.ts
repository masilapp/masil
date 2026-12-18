"use client";

import { useLiveQuery, unwrap, type LiveSubscription } from "@/hooks/use-live-query";
import { createClient } from "@/lib/supabase/client";
import type { Checklist, Expense, Flight, Poll, ScheduleItem, Settlement, TransportSummary } from "@/types/db";

function selectTripRows(table: string, tripId: string, columns: string) {
  return createClient().from(table).select(columns).eq("trip_id", tripId);
}

type TripQuery<T> = {
  key: string;
  fetch: () => Promise<T>;
  subs: LiveSubscription[];
};

function tripQuery<T>(
  key: string,
  table: string,
  order: (query: ReturnType<typeof selectTripRows>) => ReturnType<typeof selectTripRows>,
  { columns = "*", relatedTables = [] }: { columns?: string; relatedTables?: string[] } = {},
): (tripId: string) => TripQuery<T[]> {
  return (tripId) => ({
    key: `${key}:${tripId}`,
    fetch: () => unwrap(order(selectTripRows(table, tripId, columns)).overrideTypes<T[], { merge: false }>()),
    subs: [{ table, filter: `trip_id=eq.${tripId}` }, ...relatedTables.map((table) => ({ table }))],
  });
}

/** 여행방 데이터 조회 함수 (훅과 오프라인 저장에서 공용) */
export const tripQueries = {
  flights: tripQuery<Flight>("flights", "flights", (q) => q.order("departure_time")),
  schedule: tripQuery<ScheduleItem>("schedule", "schedule_items", (q) => q.order("date").order("order_index")),
  expenses: tripQuery<Expense>("expenses", "expenses", (q) => q.order("created_at", { ascending: false }), {
    columns: "*, expense_splits(*)",
    relatedTables: ["expense_splits"],
  }),
  settlements: tripQuery<Settlement>("settlements", "settlements", (q) => q.order("created_at", { ascending: false })),
  polls: tripQuery<Poll>("polls", "polls", (q) => q.order("created_at", { ascending: false }), {
    columns: "*, poll_options(*, poll_votes(user_id))",
    relatedTables: ["poll_options", "poll_votes"],
  }),
  checklists: tripQuery<Checklist>(
    "checklists",
    "checklists",
    (q) => q.order("created_at").order("order_index", { referencedTable: "checklist_items" }),
    { columns: "*, checklist_items(*)", relatedTables: ["checklist_items"] },
  ),
  transport: tripQuery<TransportSummary>("transport", "transport_summaries", (q) => q.order("date")),
};

function useTripQuery<T>(q: TripQuery<T[]>) {
  return useLiveQuery(q.key, q.fetch, q.subs, []);
}

export const useFlights = (tripId: string) => useTripQuery(tripQueries.flights(tripId));
export const useScheduleItems = (tripId: string) => useTripQuery(tripQueries.schedule(tripId));
export const useExpenses = (tripId: string) => useTripQuery(tripQueries.expenses(tripId));
export const useSettlements = (tripId: string) => useTripQuery(tripQueries.settlements(tripId));
export const usePolls = (tripId: string) => useTripQuery(tripQueries.polls(tripId));
export const useChecklists = (tripId: string) => useTripQuery(tripQueries.checklists(tripId));
export const useTransportSummaries = (tripId: string) => useTripQuery(tripQueries.transport(tripId));
