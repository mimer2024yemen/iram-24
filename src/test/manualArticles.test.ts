import { describe, it, expect } from "vitest";
import { mergeManual, type Article } from "@/hooks/useArticles";

const mk = (id: string, hoursAgo: number, is_manual = false): Article => ({
  id, title: id, description: null, content: null, url: "", image_url: null, category: "سياسة", language: "AR",
  published_at: new Date(Date.now() - hoursAgo * 3600e3).toISOString(), views: 0, source_id: null,
  created_at: new Date().toISOString(), author_name: null, author_image_url: null, is_manual,
});

describe("manual articles in the public feed", () => {
  it("shows a just-published manual article first even when the GitHub feed is full", () => {
    const feed = Array.from({ length: 30 }, (_, i) => mk(`rss-${i}`, i + 1));
    const out = mergeManual(feed, [mk("manual-1", 0, true)], 30);
    expect(out[0].id).toBe("manual-1");
    expect(out).toHaveLength(30);
  });
  it("does not duplicate an article present in both sources", () => {
    const a = mk("x", 1, true);
    expect(mergeManual([a], [a], 10)).toHaveLength(1);
  });
});
