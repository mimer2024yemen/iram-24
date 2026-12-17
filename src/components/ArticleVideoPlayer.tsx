import { useEffect, useRef, useState } from "react";
import type Hls from "hls.js";
import { Play } from "lucide-react";
import { parseVideoUrl } from "@/lib/articleVideo";

let twitterLoader: Promise<any> | undefined;
function loadTwitter() {
  return twitterLoader ||= new Promise((resolve, reject) => {
    const w = window as any;
    if (w.twttr?.widgets) return resolve(w.twttr);
    const script = document.createElement("script");
    script.src = "https://platform.twitter.com/widgets.js";
    script.async = true;
    script.onload = () => w.twttr.ready(() => resolve(w.twttr));
    script.onerror = () => { twitterLoader = undefined; script.remove(); reject(new Error("X unavailable")); };
    document.body.appendChild(script);
  });
}

export default function ArticleVideoPlayer({ url, poster, title = "فيديو المقال" }: { url: string; poster?: string | null; title?: string }) {
  const source = parseVideoUrl(url);
  const [active, setActive] = useState(false);
  const [error, setError] = useState("");
  const [levels, setLevels] = useState<{ height: number; bitrate: number }[]>([]);
  const [quality, setQuality] = useState(-1);
  const video = useRef<HTMLVideoElement>(null);
  const tweet = useRef<HTMLDivElement>(null);
  const hls = useRef<Hls | null>(null);
  useEffect(() => { setActive(false); setError(""); setLevels([]); setQuality(-1); }, [url]);
  useEffect(() => {
    if (!active || !source) return;
    let alive = true;
    if (source.provider === "x" && tweet.current) {
      const container = tweet.current;
      container.replaceChildren();
      loadTwitter().then(t => alive && t.widgets.createTweet(source.id, container, { dnt: true, theme: "dark", conversation: "none" }))
        .then(result => { if (alive && !result) setError("تعذر تضمين هذا المنشور؛ قد يكون خاصًا أو غير متاح."); })
        .catch(() => alive && setError("تعذر تحميل مشغل X."));
    }
    if (source.provider === "direct" && video.current) {
      const el = video.current;
      if (!source.hls || el.canPlayType("application/vnd.apple.mpegurl")) el.src = source.url;
      else import("hls.js").then(({ default: HLS }) => {
        if (!alive) return;
        if (!HLS.isSupported()) { setError("المتصفح لا يدعم هذا البث."); return; }
        const instance = new HLS({ capLevelToPlayerSize: true, maxBufferLength: 15, maxMaxBufferLength: 30 });
        hls.current = instance;
        instance.loadSource(source.url);
        instance.attachMedia(el);
        instance.on(HLS.Events.MANIFEST_PARSED, () => alive && setLevels(instance.levels));
        instance.on(HLS.Events.ERROR, (_, data) => { if (alive && data.fatal) setError("تعذر تشغيل الفيديو. تحقق من الرابط وإتاحة المصدر."); });
      }).catch(() => alive && setError("تعذر تحميل المشغل."));
    }
    return () => { alive = false; hls.current?.destroy(); hls.current = null; if (video.current) { video.current.removeAttribute("src"); video.current.load(); } };
  }, [active, url]);
  if (!source) return <p className="text-sm text-muted-foreground">رابط الفيديو غير مدعوم.</p>;
  const image = poster || source.thumbnail;
  return (
    <section aria-label="فيديو المقال" className={`my-6 overflow-hidden rounded-xl border border-border bg-card ${source.vertical ? "max-w-sm mx-auto" : "w-full"}`}>
      {!active ? (
        <button type="button" aria-label="تشغيل فيديو المقال" onClick={() => setActive(true)} className={`relative w-full flex items-center justify-center bg-secondary ${source.vertical ? "aspect-[9/16]" : "aspect-video"}`}>
          {image && <img src={image} alt="الصورة المصغرة للفيديو" loading="lazy" className="absolute inset-0 w-full h-full object-cover" />}
          <span className="relative flex items-center gap-3 rounded-full bg-primary px-6 py-3 text-primary-foreground shadow-lg"><Play size={22} /> تشغيل الفيديو</span>
        </button>
      ) : source.embed ? (
        <iframe src={source.embed} title={title} loading="lazy" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" className={`w-full border-0 ${source.vertical ? "aspect-[9/16]" : "aspect-video"}`} />
      ) : source.provider === "x" ? <div ref={tweet} className="min-h-64 flex justify-center" /> : (
        <video ref={video} controls playsInline preload="none" poster={image || undefined} onError={() => setError("تعذر تشغيل الفيديو؛ قد لا يسمح المصدر بالعرض الخارجي.")} className="w-full max-h-[70vh] bg-secondary" />
      )}
      {levels.length > 1 && <label className="flex items-center gap-2 p-3 text-sm">جودة الفيديو<select aria-label="جودة الفيديو" value={quality} onChange={e => { const level = Number(e.target.value); setQuality(level); if (hls.current) hls.current.currentLevel = level; }} className="bg-input rounded px-2 py-1"><option value={-1}>تلقائي حسب سرعة الاتصال</option>{levels.map((l, i) => <option key={i} value={i}>{l.height ? `${l.height}p` : `${Math.round(l.bitrate / 1000)} kbps`}</option>)}</select></label>}
      {error && <p role="alert" className="p-3 text-sm text-destructive">{error}</p>}
      <p className="px-3 py-2 text-xs text-muted-foreground">يُحمّل الفيديو عند طلب التشغيل فقط. جودة فيديوهات المنصات تُدار من مشغلها الأصلي.</p>
    </section>
  );
}