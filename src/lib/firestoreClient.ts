// Supabase-compatible query layer on top of Firestore, so every screen keeps
// its existing `supabase.from(...)` code while the data lives in Firebase.
// Firestore composite indexes cannot be created on this plan, so queries use
// only single-field server filters and finish sorting/filtering in the browser.
import {
  collection, doc, getDoc, getDocs, query, where, orderBy, limit as fsLimit,
  writeBatch, getCountFromServer, setDoc, QueryConstraint,
} from "firebase/firestore";
import {
  signInWithEmailAndPassword, signOut, onAuthStateChanged, User,
} from "firebase/auth";
import { firestore, firebaseAuth } from "./firebase";

type Filter = { op: string; col: string; val: any };
type Result = { data: any; error: any; count?: number | null };

// Fields selective enough to filter on the server without an order index.
const SELECTIVE = new Set(["id", "is_manual", "source_id", "is_breaking", "is_featured", "url", "user_id", "fingerprint", "slug"]);
const LARGE = new Set(["articles", "page_views", "article_history"]);

const norm = (v: any) => (v === undefined ? null : v);
function likeToRegex(p: string) {
  const esc = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".");
  return new RegExp(`^${esc}$`, "is");
}
function cmp(a: any, b: any) {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}
export function matches(row: any, f: Filter): boolean {
  const v = row?.[f.col];
  switch (f.op) {
    case "eq": return norm(v) === norm(f.val) || (v != null && f.val != null && String(v) === String(f.val) && typeof f.val !== "boolean");
    case "neq": return norm(v) !== norm(f.val);
    case "gt": return v != null && v > f.val;
    case "gte": return v != null && v >= f.val;
    case "lt": return v != null && v < f.val;
    case "lte": return v != null && v <= f.val;
    case "in": return (f.val || []).includes(v);
    case "is": return norm(v) === norm(f.val);
    case "ilike": case "like": return v != null && likeToRegex(String(f.val)).test(String(v));
    case "contains": return Array.isArray(v) && (f.val || []).every((x: any) => v.includes(x));
    case "not": return !matches(row, f.val);
    case "or": return (f.val as Filter[]).some((g) => matches(row, g));
    default: return true;
  }
}
function parseOr(expr: string): Filter[] {
  return expr.split(",").map((part) => {
    const [col, op, ...rest] = part.split(".");
    return { col, op, val: rest.join(".") };
  });
}
const nowIso = () => new Date().toISOString();
const newId = () => (crypto as any).randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const clean = (o: any) => JSON.parse(JSON.stringify(o ?? {}));

class Builder implements PromiseLike<Result> {
  private filters: Filter[] = [];
  private orders: { col: string; asc: boolean }[] = [];
  private lim: number | null = null;
  private from_ = 0;
  private mode: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private payload: any = null;
  private single_: "one" | "maybe" | null = null;
  private countOnly = false;
  private wantCount = false;
  private returning = false;
  constructor(private table: string) {}

  select(_cols?: string, opts?: { count?: string; head?: boolean }) {
    if (this.mode !== "select") this.returning = true;
    if (opts?.count) this.wantCount = true;
    if (opts?.head) this.countOnly = true;
    return this;
  }
  insert(rows: any) { this.mode = "insert"; this.payload = rows; return this; }
  upsert(rows: any, _o?: any) { this.mode = "upsert"; this.payload = rows; return this; }
  update(vals: any) { this.mode = "update"; this.payload = vals; return this; }
  delete() { this.mode = "delete"; return this; }
  eq(col: string, val: any) { this.filters.push({ op: "eq", col, val }); return this; }
  neq(col: string, val: any) { this.filters.push({ op: "neq", col, val }); return this; }
  gt(col: string, val: any) { this.filters.push({ op: "gt", col, val }); return this; }
  gte(col: string, val: any) { this.filters.push({ op: "gte", col, val }); return this; }
  lt(col: string, val: any) { this.filters.push({ op: "lt", col, val }); return this; }
  lte(col: string, val: any) { this.filters.push({ op: "lte", col, val }); return this; }
  in(col: string, val: any[]) { this.filters.push({ op: "in", col, val }); return this; }
  is(col: string, val: any) { this.filters.push({ op: "is", col, val }); return this; }
  ilike(col: string, val: string) { this.filters.push({ op: "ilike", col, val }); return this; }
  like(col: string, val: string) { this.filters.push({ op: "like", col, val }); return this; }
  contains(col: string, val: any) { this.filters.push({ op: "contains", col, val }); return this; }
  not(col: string, op: string, val: any) { this.filters.push({ op: "not", col, val: { col, op, val } }); return this; }
  or(expr: string) { this.filters.push({ op: "or", col: "", val: parseOr(expr) }); return this; }
  match(obj: Record<string, any>) { for (const [k, v] of Object.entries(obj)) this.eq(k, v); return this; }
  filter(col: string, op: string, val: any) { this.filters.push({ op, col, val }); return this; }
  order(col: string, o?: { ascending?: boolean }) { this.orders.push({ col, asc: o?.ascending ?? true }); return this; }
  limit(n: number) { this.lim = n; return this; }
  range(a: number, b: number) { this.from_ = a; this.lim = b - a + 1; return this; }
  single() { this.single_ = "one"; return this; }
  maybeSingle() { this.single_ = "maybe"; return this; }

  then<A = Result, B = never>(ok?: (v: Result) => A | PromiseLike<A>, bad?: (e: any) => B | PromiseLike<B>) {
    return this.run().then(ok, bad);
  }

  private async fetchRows(forWrite = false): Promise<any[]> {
    const col = collection(firestore, this.table);
    const idEq = this.filters.find((f) => f.op === "eq" && f.col === "id");
    if (idEq) {
      const snap = await getDoc(doc(col, String(idEq.val)));
      let rows = snap.exists() ? [{ id: snap.id, ...snap.data(), __doc: snap.id }] : [];
      if (!rows.length) {
        const q = await getDocs(query(col, where("id", "==", idEq.val), fsLimit(5)));
        rows = q.docs.map((d) => ({ id: d.id, ...d.data(), __doc: d.id }));
      }
      return rows;
    }
    const cons: QueryConstraint[] = [];
    if (LARGE.has(this.table)) {
      const sel = this.filters.filter((f) => f.op === "eq" && SELECTIVE.has(f.col));
      if (sel.length) {
        cons.push(where(sel[0].col, "==", sel[0].val));
        cons.push(fsLimit(2000));
      } else {
        const o = this.orders[0];
        const wanted = (this.lim ?? 50) + this.from_;
        const extra = this.filters.length ? 8 : 1;
        if (o) cons.push(orderBy(o.col, o.asc ? "asc" : "desc"));
        else if (!forWrite) cons.push(orderBy("published_at", "desc"));
        cons.push(fsLimit(Math.min(Math.max(wanted * extra, 100), forWrite ? 2000 : 1500)));
      }
    }
    const snap = await getDocs(cons.length ? query(col, ...cons) : col);
    return snap.docs.map((d) => ({ id: d.id, ...d.data(), __doc: d.id }));
  }

  private shape(rows: any[]) {
    let out = rows.filter((r) => this.filters.every((f) => matches(r, f)));
    for (const o of [...this.orders].reverse()) out.sort((a, b) => (o.asc ? 1 : -1) * cmp(a[o.col], b[o.col]));
    if (!this.orders.length && LARGE.has(this.table)) out.sort((a, b) => cmp(b.published_at || b.created_at, a.published_at || a.created_at));
    return out;
  }
  private strip = (r: any) => { const { __doc, ...rest } = r; return rest; };

  private async run(): Promise<Result> {
    try {
      if (this.mode === "insert" || this.mode === "upsert") return await this.write();
      if (this.mode === "update" || this.mode === "delete") return await this.modify();
      if (this.countOnly) {
        const simple = this.filters.every((f) => f.op === "eq");
        if (simple) {
          const cons = this.filters.map((f) => where(f.col, "==", f.val));
          const c = await getCountFromServer(query(collection(firestore, this.table), ...cons));
          return { data: null, error: null, count: c.data().count };
        }
        const range = this.filters.find((f) => ["gte", "gt", "lte", "lt"].includes(f.op));
        if (range && this.filters.length === 1) {
          const opMap: any = { gte: ">=", gt: ">", lte: "<=", lt: "<" };
          const c = await getCountFromServer(query(collection(firestore, this.table), where(range.col, opMap[range.op], range.val)));
          return { data: null, error: null, count: c.data().count };
        }
        const rows = this.shape(await this.fetchRows());
        return { data: null, error: null, count: rows.length };
      }
      const all = this.shape(await this.fetchRows());
      const page = (this.lim != null ? all.slice(this.from_, this.from_ + this.lim) : all.slice(this.from_)).map(this.strip);
      if (this.single_) {
        if (!page.length) return this.single_ === "one" ? { data: null, error: { message: "Row not found", code: "PGRST116" } } : { data: null, error: null };
        return { data: page[0], error: null };
      }
      return { data: page, error: null, count: this.wantCount ? all.length : null };
    } catch (e: any) {
      console.warn(`[firestore] ${this.table}:`, e?.message || e);
      return { data: null, error: { message: e?.message || String(e), code: e?.code } };
    }
  }

  private async write(): Promise<Result> {
    const list = (Array.isArray(this.payload) ? this.payload : [this.payload]).map((r: any) => {
      const id = r.id || newId();
      return clean({ created_at: nowIso(), ...r, id, updated_at: nowIso() });
    });
    const batch = writeBatch(firestore);
    for (const r of list) batch.set(doc(firestore, this.table, String(r.id)), r, { merge: this.mode === "upsert" });
    await batch.commit();
    const data = this.single_ ? list[0] : list;
    return { data: this.returning || this.single_ ? data : null, error: null };
  }

  private async modify(): Promise<Result> {
    const rows = this.shape(await this.fetchRows(true));
    const batch = writeBatch(firestore);
    const editorialChange = this.payload && Object.keys(this.payload).some(k => k !== "views");
    const vals = this.mode === "update" ? clean({ ...this.payload, ...(editorialChange ? { updated_at: nowIso() } : {}) }) : null;
    for (const r of rows) {
      const ref = doc(firestore, this.table, r.__doc);
      if (vals) batch.update(ref, vals); else batch.delete(ref);
    }
    if (rows.length) await batch.commit();
    const out = rows.map((r) => ({ ...this.strip(r), ...(vals || {}) }));
    if (this.single_) return { data: out[0] ?? null, error: out.length || this.single_ === "maybe" ? null : { message: "Row not found" } };
    return { data: this.returning ? out : null, error: null };
  }
}

// ---- auth (Firebase Auth, email + password; public sign-up is disabled) ----
const toUser = (u: User | null) => (u ? { id: u.uid, email: u.email, user_metadata: {} } : null);
const toSession = (u: User | null) => (u ? { user: toUser(u), access_token: "" } : null);
let authReady: Promise<void> | null = null;
const waitAuth = () =>
  (authReady ||= new Promise<void>((r) => { const off = onAuthStateChanged(firebaseAuth, () => { off(); r(); }); }));

const auth = {
  async signInWithPassword({ email, password }: { email: string; password: string }) {
    try {
      const c = await signInWithEmailAndPassword(firebaseAuth, email.trim(), password);
      return { data: { user: toUser(c.user), session: toSession(c.user) }, error: null };
    } catch (e: any) {
      return { data: { user: null, session: null }, error: { message: e?.code || e?.message } };
    }
  },
  async signOut() { await signOut(firebaseAuth); return { error: null }; },
  async getSession() { await waitAuth(); return { data: { session: toSession(firebaseAuth.currentUser) }, error: null }; },
  async getUser() { await waitAuth(); return { data: { user: toUser(firebaseAuth.currentUser) }, error: null }; },
  onAuthStateChanged: undefined as any,
  onAuthStateChange(cb: (event: string, session: any) => void) {
    let first = true;
    const off = onAuthStateChanged(firebaseAuth, (u) => {
      cb(first ? "INITIAL_SESSION" : u ? "SIGNED_IN" : "SIGNED_OUT", toSession(u));
      first = false;
    });
    return { data: { subscription: { unsubscribe: off } } };
  },
};

// ---- storage: Firebase Storage needs the paid plan, so small images are
// compressed and kept in a Firestore "media" document as a data URL. ----
const MAX_MEDIA = 900_000;
const mediaUrls = new Map<string, string>();
function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = bad; r.readAsDataURL(file); });
}
const storage = {
  from(bucket: string) {
    return {
      async upload(name: string, file: Blob, _o?: any) {
        try {
          const url = await readAsDataUrl(file);
          if (url.length > MAX_MEDIA) return { data: null, error: { message: "الملف كبير جدا للخطة المجانية (الحد ~650KB). استخدم رابطا مباشرا للصورة أو الفيديو." } };
          const id = `${bucket}__${name}`.replace(/[\/]/g, "_");
          await setDoc(doc(firestore, "media", id), { bucket, name, url, created_at: nowIso() });
          mediaUrls.set(`${bucket}/${name}`, url);
          return { data: { path: name }, error: null };
        } catch (e: any) { return { data: null, error: { message: e?.message || String(e) } }; }
      },
      getPublicUrl(name: string) { return { data: { publicUrl: mediaUrls.get(`${bucket}/${name}`) || "" } }; },
      async remove(_names: string[]) { return { data: null, error: null }; },
    };
  },
};

const functions = {
  async invoke(_name: string, _o?: any) {
    return { data: null, error: new Error("هذه الأداة تحتاج خادما مدفوعا وغير متاحة في الخطة المجانية.") };
  },
};

export const firestoreDb: any = {
  from: (t: string) => new Builder(t),
  auth,
  storage,
  functions,
  rpc: async () => ({ data: null, error: { message: "rpc not available on Firestore" } }),
  channel: () => ({ on() { return this; }, subscribe() { return this; } }),
  removeChannel: () => {},
};
