import { useEffect, useState } from "react";
import { supabase } from "@/lib/dataClient";
import { getBlockedWords, removeBlockedWords } from "@/lib/blockedWords";
import { fetchFromCdn } from "@/lib/cdnFeed";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { edgeUrl } from "@/config/backend";

export interface Article {
  id: string;
  title: string;
  description: string | null;
  content: string | null;
  url: string;
  image_url: string | null;
  category: string;
  language: string;
  published_at: string | null;
  views: number | null;
  source_id: string | null;
  created_at: string;
  author_name: string | null;
  author_image_url: string | null;
  is_manual: boolean;
  updated_at?: string | null;
  status?: string | null;
  video_url?: string | null;
  video_thumbnail?: string | null;
}

const MEM_CACHE = new Map<string, { data: Article[]; ts: number }>();
const CACHE_TTL = 60_000;
const STALE_TTL = 24 * 60 * 60 * 1000;

const COLS =
  "id,title,description,url,image_url,category,language,published_at,views,source_id,created_at,author_name,author_image_url,is_manual,updated_at,status,video_url,video_thumbnail";

const LRU_KEY = "eram_cache_index";
const LRU_MAX = 50;
function readLRU(): string[] {
  try { return JSON.parse(localStorage.getItem(LRU_KEY) || "[]"); } catch { return []; }
}
function writeLRU(list: string[]) {
  try { localStorage.setItem(LRU_KEY, JSON.stringify(list)); } catch {}
}
function touchLRU(key: string) {
  let list = readLRU().filter((k) => k !== key);
  list.unshift(key);
  while (list.length > LRU_MAX) {
    const evict = list.pop();
    if (evict) { try { localStorage.removeItem("eram_cache_" + evict); } catch {} }
  }
  writeLRU(list);
}

function readPersisted(key: string) {
  try {
    const raw = localStorage.getItem("eram_cache_" + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { data: Article[]; ts: number };
    if (Date.now() - parsed.ts > STALE_TTL) return null;
    return parsed;
  } catch { return null; }
}
function writePersisted(key: string, data: Article[]) {
  try {
    localStorage.setItem("eram_cache_" + key, JSON.stringify({ data, ts: Date.now() }));
    touchLRU(key);
  } catch {}
}

export function getCachedArticleById(id: string): Article | null {
  for (const entry of MEM_CACHE.values()) {
    const found = entry.data.find((article) => article.id === id);
    if (found) return found;
  }
  try {
    for (const key of readLRU()) {
      const parsed = readPersisted(key);
      const found = parsed?.data.find((article) => article.id === id);
      if (found) return found;
    }
  } catch {}
  return null;
}

export function getCachedRelatedArticles(article: Pick<Article, "id" | "category" | "language">, limit = 6): Article[] {
  const seen = new Set<string>([article.id]);
  const all: Article[] = [];
  const pushMany = (items?: Article[]) => {
    for (const item of items || []) {
      if (!item?.id || seen.has(item.id)) continue;
      seen.add(item.id);
      all.push(item);
    }
  };

  for (const entry of MEM_CACHE.values()) pushMany(entry.data);
  try {
    for (const key of readLRU()) pushMany(readPersisted(key)?.data);
  } catch {}

  const sameCategory = all.filter((a) => a.language === article.language && a.category === article.category);
  const sameLanguage = all.filter((a) => a.language === article.language && a.category !== article.category);
  return [...sameCategory, ...sameLanguage].slice(0, limit);
}

// (unused legacy helper removed)

async function fetchEdgeDirect(language: string, category: string | undefined, limit: number): Promise<Article[] | null> {
  try {
    const params = new URLSearchParams({ lang: language, limit: String(limit) });
    if (category && category !== "الرئيسية" && category !== "Home") params.set("category", category);
    const base = edgeUrl("home-feed");
    if (!base) return null;
    const url = `${base}?${params.toString()}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY}`,
      },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = await res.json();
    const rows = (json?.articles as Article[]) || [];
    return Array.isArray(rows) ? rows : null;
  } catch { return null; }
}

async function fetchDirect(language: string, category: string | undefined, limit: number): Promise<Article[] | null> {
  const read = (field: string) => {
    let q = supabase.from("articles").select(COLS).eq("language", language).order(field, { ascending: false }).limit(limit);
    if (category && category !== "الرئيسية" && category !== "Home") q = q.eq("category", category);
    return q;
  };
  const result = await Promise.race([
    Promise.all([read("published_at"), read("updated_at")]),
    new Promise<null>(resolve => setTimeout(() => resolve(null), 3500)),
  ]);
  if (!result || result[0].error) return null;
  return mergeManual(result[0].data || [], result[1].error ? [] : result[1].data || [], limit);
}

/** Admin-published articles live only in the database; fetch them separately so
 * the GitHub JSON feed never hides them. Short timeout keeps the page fast. */
export async function fetchManualArticles(language: string, category: string | undefined, limit = 20): Promise<Article[]> {
  try {
    let q = supabase
      .from("articles")
      .select(COLS)
      .eq("language", language)
      .eq("is_manual", true)
      .order("published_at", { ascending: false })
      .limit(limit);
    if (category && category !== "الرئيسية" && category !== "Home") q = q.eq("category", category);
    const timer = new Promise<null>((r) => setTimeout(() => r(null), 3000));
    const result = await Promise.race([q, timer]);
    if (!result || (result as any).error) return [];
    return ((result as any).data as Article[]) || [];
  } catch { return []; }
}

export function isPublishedArticle(a: Article): boolean {
  return !a.status || ["published", "publish"].includes(a.status.toLowerCase());
}
export function articleTimestamp(a: Article): number {
  return Math.max(...[a.published_at, a.updated_at, a.created_at].map(d => d ? new Date(d).getTime() || 0 : 0));
}
export function compareArticleRecency(a: Article, b: Article): number {
  return articleTimestamp(b) - articleTimestamp(a) || a.id.localeCompare(b.id);
}

/** Merge manual articles into a feed: dedupe by id, newest first. */
export function mergeManual(feed: Article[], manual: Article[], limit: number): Article[] {
  const seen = new Set<string>();
  const all = [...manual, ...feed].filter((a) => (a?.id && !seen.has(a.id) ? (seen.add(a.id), true) : false));
  return all.filter(isPublishedArticle).sort(compareArticleRecency).slice(0, limit);
}

/** Clear every cached feed so a just-published article appears immediately. */
export function invalidateArticleCache() {
  MEM_CACHE.clear();
  window.dispatchEvent(new Event("eram:articles-changed"));
  try {
    for (const key of readLRU()) localStorage.removeItem("eram_cache_" + key);
    localStorage.removeItem(LRU_KEY);
  } catch {}
}

// Find any cached entry for the same language+category with >= limit, slice it.
function findRelatedCache(language: string, category: string | undefined, limit: number) {
  const prefix = `${language}|${category || ""}|`;
  let best: { data: Article[]; ts: number } | null = null;
  for (const [k, v] of MEM_CACHE.entries()) {
    if (k.startsWith(prefix) && v.data.length >= limit) {
      if (!best || v.ts > best.ts) best = v;
    }
  }
  return best;
}

export function useArticles(language: "AR" | "EN", category?: string, limit = 30) {
  const cacheKey = `${language}|${category || ""}|${limit}`;
  const client = useQueryClient();
  const queryKey = ["articles", language, category || "", limit];
  const initial = MEM_CACHE.get(cacheKey) || findRelatedCache(language, category, limit) || readPersisted(cacheKey);
  const result = useQuery({
    queryKey,
    initialData: initial?.data,
    initialDataUpdatedAt: initial?.ts,
    staleTime: CACHE_TTL,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      // Firestore is authoritative. CDN is a fast derived fallback, never a manual pin list.
      const direct = await fetchDirect(language, category, limit);
      let data: Article[];
      if (direct !== null) {
        data = mergeManual(direct, [], limit);
      } else {
        const manual = await fetchManualArticles(language, category, limit);
        const cdn = await fetchFromCdn(language, category, limit);
        const fallback = cdn?.length ? cdn : await fetchEdgeDirect(language, category, limit);
        if (!fallback?.length && !manual.length) throw new Error("تعذر تحديث الأخبار؛ نحتفظ بآخر نسخة متاحة.");
        data = mergeManual(fallback || [], manual, limit);
      }
      const blocked = await getBlockedWords();
      if (blocked.length) data = data.map(a => ({ ...a, title: removeBlockedWords(a.title || "", blocked), description: a.description ? removeBlockedWords(a.description, blocked) : a.description }));
      MEM_CACHE.set(cacheKey, { data, ts: Date.now() });
      writePersisted(cacheKey, data);
      return data;
    },
  });
  useEffect(() => {
    const invalidate = () => client.invalidateQueries({ queryKey: ["articles"] });
    window.addEventListener("eram:articles-changed", invalidate);
    return () => window.removeEventListener("eram:articles-changed", invalidate);
  }, [client]);
  return { articles: result.data || [], loading: result.isLoading, error: result.error };
}

export function useFetchSettings() {
  const [settings, setSettings] = useState<{
    auto_fetch_enabled: boolean;
    fetch_interval: number;
    last_fetch_time: string | null;
    last_fetch_count: number | null;
  } | null>(null);

  useEffect(() => {
    const fetch = async () => {
      const { data } = await supabase.from("fetch_settings").select("*").limit(1).single();
      if (data) setSettings(data);
    };
    fetch();
  }, []);

  return { settings, setSettings };
}
