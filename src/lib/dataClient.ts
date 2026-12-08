// Single data entry point for the whole site. Firestore is the primary
// database; set VITE_DATA_BACKEND=supabase at build time to roll back.
import { supabase as supabaseClient } from "@/integrations/supabase/client";
import { firestoreDb } from "./firestoreClient";

export const DATA_BACKEND = ((import.meta.env.VITE_DATA_BACKEND as string) || "firebase").toLowerCase();
export const supabase: any = DATA_BACKEND === "supabase" ? supabaseClient : firestoreDb;
