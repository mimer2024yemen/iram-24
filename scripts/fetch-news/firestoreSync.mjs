// Stores only NEW incoming articles in Firebase Firestore (free Spark plan).
// Never imports the old archive. Silently skips when the service account
// secret is missing or Firestore is not enabled yet, so fetching never stops.
import { idFromFingerprint } from "./supabaseSync.mjs";
import { createRequire } from "node:module";
const requireAdmin = createRequire(new URL("./package.json", import.meta.url));
let dbPromise = null;

/** Firestore row in the same shape the site and admin panel read. */
export function toFirestoreArticle(a, lang, now = new Date().toISOString()) {
  const row = JSON.parse(JSON.stringify(a));
  return {
    content: null, views: 0, author_name: null, author_image_url: null,
    ...row,
    id: row.id || idFromFingerprint(row.fingerprint),
    language: row.language || lang,
    is_manual: false,
    lang,
    created_at: row.created_at || now,
    stored_at: now,
  };
}

/** Active sources managed in the admin panel (Firestore news_sources). */
export async function loadFirestoreSources(database) {
  const db = database || await getDb();
  if (!db) return null;
  const snap = await db.collection("news_sources").where("is_active", "==", true).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** Writes per-source fetch status back so the admin panel shows it. */
export async function recordFirestoreRun(sourceResults, inserted, database) {
  const db = database || await getDb();
  if (!db) return;
  const now = new Date().toISOString();
  for (const r of sourceResults) {
    try { await db.collection("news_sources").doc(String(r.id)).update({ last_fetch: now, last_fetch_status: r.ok ? "success" : "error" }); } catch {}
  }
  const fs = await db.collection("fetch_settings").limit(1).get();
  if (!fs.empty) await fs.docs[0].ref.update({ last_fetch_at: now, last_fetch_count: inserted });
}

export async function getDb() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) return null;
  if (!dbPromise) {
    dbPromise = (async () => {
      const { initializeApp, cert, getApps } = requireAdmin("firebase-admin/app");
      const { getFirestore } = requireAdmin("firebase-admin/firestore");
      const app = getApps()[0] || initializeApp({ credential: cert(JSON.parse(raw)) });
      return getFirestore(app);
    })();
  }
  return dbPromise;
}

export async function syncFirestore(lang, fresh, database) {
  const db = database || await getDb();
  if (!db) return { enabled: false, written: 0 };
  let written = 0;
  // Chunk transactions, not article count: retain every incoming story.
  const batchItems = fresh.filter(a => a?.fingerprint);
  for (let i = 0; i < batchItems.length; i += 400) {
    const batch = db.batch();
    for (const a of batchItems.slice(i, i + 400)) {
      if (!a?.fingerprint) continue;
      const ref = db.collection("articles").doc(String(a.fingerprint));
      batch.create(ref, toFirestoreArticle(a, lang));
    }
    try {
      await batch.commit();
      written += batchItems.slice(i, i + 400).length;
    } catch (e) {
      // ALREADY_EXISTS => commit per doc so existing ones are never overwritten
      if (e?.code === 6) {
        for (const a of batchItems.slice(i, i + 400)) {
          try { await db.collection("articles").doc(String(a.fingerprint)).create(toFirestoreArticle(a, lang)); written++; } catch (error) { if (error?.code !== 6) throw error; }
        }
      } else throw e;
    }
  }
  return { enabled: true, written };
}
