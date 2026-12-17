export type VideoSource = { provider: "youtube" | "facebook" | "x" | "direct"; url: string; embed?: string; thumbnail?: string; vertical: boolean; hls?: boolean; id?: string };

/** Only explicit public provider URL shapes become embeds; never accept arbitrary iframe URLs. */
export function parseVideoUrl(raw: string): VideoSource | null {
  if (/^data:video\/(?:mp4|webm|quicktime);base64,[A-Za-z0-9+/=]+$/.test(raw) && raw.length < 900_000) return { provider: "direct", url: raw, vertical: false };
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" || u.username || u.password) return null;
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (["youtube.com", "m.youtube.com", "youtu.be"].includes(host)) {
      const id = host === "youtu.be" ? u.pathname.slice(1) : u.searchParams.get("v") || u.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1];
      if (!id || !/^[\w-]{11}$/.test(id)) return null;
      return { provider: "youtube", id, url: `https://www.youtube.com/watch?v=${id}`, embed: `https://www.youtube-nocookie.com/embed/${id}?playsinline=1&rel=0`, thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, vertical: u.pathname.startsWith("/shorts/") };
    }
    if (["facebook.com", "m.facebook.com", "web.facebook.com"].includes(host)) {
      if (!(/^\/(?:reel|watch|[^/]+\/videos)(?:\/|$)/.test(u.pathname))) return null;
      return { provider: "facebook", url: u.href, embed: `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(u.href)}&show_text=false`, vertical: u.pathname.startsWith("/reel/") };
    }
    if (["x.com", "twitter.com", "mobile.twitter.com"].includes(host)) {
      const id = u.pathname.match(/^\/[^/]+\/status\/(\d+)(?:\/|$)/)?.[1];
      return id ? { provider: "x", id, url: `https://twitter.com/i/status/${id}`, vertical: false } : null;
    }
    if (/\.(mp4|webm|mov|m3u8)$/i.test(u.pathname)) {
      if (host === "localhost" || host.endsWith(".local") || /^[\d.]+$/.test(host) || host.includes(":")) return null;
      return { provider: "direct", url: u.href, vertical: false, hls: /\.m3u8$/i.test(u.pathname) };
    }
    return null;
  } catch { return null; }
}