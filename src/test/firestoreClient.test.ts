import { describe, it, expect, vi } from "vitest";
vi.mock("@/lib/firebase", () => ({ firestore: {}, firebaseAuth: {} }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
import { matches } from "@/lib/firestoreClient";

describe("Firestore query filters", () => {
  const row = { is_manual: true, title: "خبر عاجل اليوم", created_at: "2026-12-08" };
  it("keeps admin-published articles when filtering is_manual", () => {
    expect(matches(row, { op: "eq", col: "is_manual", val: true })).toBe(true);
    expect(matches({ ...row, is_manual: false }, { op: "eq", col: "is_manual", val: true })).toBe(false);
  });
  it("supports title search and date ranges", () => {
    expect(matches(row, { op: "ilike", col: "title", val: "%عاجل%" })).toBe(true);
    expect(matches(row, { op: "gte", col: "created_at", val: "2026-12-09" })).toBe(false);
  });
});
