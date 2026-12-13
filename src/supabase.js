import { createClient } from "@supabase/supabase-js";

// The publishable key is designed to be public: row level security decides what it can see.
const url = import.meta.env.VITE_SUPABASE_URL || "https://csyfmrpnvrcoiroddqud.supabase.co";
const key =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || "sb_publishable_i1VmIT4icxBYeydaMT3_7w_GtOhHDjd";

export const supabase = createClient(url, key, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

// Supabase returns at most 1000 rows per request, whatever .limit() says, so a long batch
// was silently cut off at its 1000th reading. Fetch page by page until a short page comes back.
// makeQuery() must return a fresh, ordered query each time (include a unique tiebreak like id).
const PAGE = 1000;
export async function fetchAll(makeQuery, max = 50000) {
  const rows = [];
  for (let from = 0; from < max; from += PAGE) {
    const { data, error } = await makeQuery().range(from, from + PAGE - 1);
    if (error) return { data: rows, error };
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return { data: rows, error: null };
}
