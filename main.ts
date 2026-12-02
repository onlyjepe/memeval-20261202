import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";

type AnyObj = { [key: string]: unknown };

type Doc = {
  id: string;
  seq: number;
  pos: number;
  freq: Map<string, number>;
  byFirst: Map<string, string[]>;
  meta: Set<string>;
  len: number;
  score: number;
  concept: number;
};

const STOP = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "for",
  "is", "are", "was", "were", "it", "its", "this", "that", "with",
  "by", "as", "at", "from", "be", "have", "has", "had", "do", "does",
  "did", "not", "no", "my", "your", "his", "her", "their", "our",
  "i", "you", "he", "she", "we", "they", "me", "him", "us", "them",
  "what", "which", "who", "whom", "when", "where", "why", "how",
  "can", "could", "should", "would", "will", "shall", "may", "might",
  "must", "if", "then", "than", "so", "such", "into", "over", "under",
  "between", "through", "during", "before", "after", "about", "against",
  "per", "via", "etc",
]);

const RESIDE = new Set([
  "live", "lives", "lived", "living", "moved", "moves", "moving",
  "relocated", "relocates", "relocating", "based", "resides",
  "residing", "resided", "settled", "settling",
]);

const CITIES = new Set([
  "lisbon", "london", "paris", "berlin", "madrid", "rome",
  "amsterdam", "vienna", "dublin", "stockholm", "oslo", "helsinki",
  "copenhagen", "warsaw", "prague", "budapest", "athens", "tokyo",
  "osaka", "kyoto", "seoul", "beijing", "shanghai", "singapore",
  "hongkong", "bangkok", "mumbai", "delhi", "bangalore", "sydney",
  "melbourne", "toronto", "vancouver", "montreal", "newyork",
  "losangeles", "sanfrancisco", "chicago", "boston", "seattle",
  "austin", "denver", "miami", "atlanta", "houston", "dallas",
  "portland", "nairobi", "lagos", "cairo", "johannesburg", "capetown",
  "mexicocity", "saopaulo", "riodejaneiro", "buenosaires", "santiago",
  "lima", "bogota", "jakarta", "kualalumpur", "manila", "hanoi",
  "taipei", "auckland", "wellington", "zurich", "geneva", "brussels",
  "munich", "hamburg", "barcelona", "valencia", "seville", "porto",
  "edinburgh", "glasgow", "manchester", "birmingham", "leeds", "lyon",
  "marseille", "nice", "naples", "milan", "turin", "florence",
  "venice", "krakow", "gdansk", "rotterdam", "utrecht", "ghent",
  "antwerp", "luxembourg", "reykjavik", "tallinn", "riga", "vilnius",
  "sofia", "bucharest", "belgrade", "zagreb", "ljubljana", "bratislava",
  "kyiv", "moscow", "petersburg", "istanbul", "ankara", "telaviv",
  "jerusalem", "dubai", "abudhabi", "doha", "riyadh", "jeddah",
  "tehran", "baghdad", "karachi", "lahore", "islamabad", "dhaka",
  "colombo", "kathmandu", "yangon", "phnompenh", "vientiane", "hochi",
]);

const asObj = (v: unknown): AnyObj =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as AnyObj) : {};

const tokensOf = (v: unknown): string[] => {
  if (typeof v !== "string") return [];
  const out: string[] = [];
  for (const raw of v.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 2 || STOP.has(raw)) continue;
    out.push(RESIDE.has(raw) ? "reside" : raw);
  }
  return out;
};

const scopeOf = (v: unknown): string[] => {
  if (typeof v === "string") return [v];
  if (!Array.isArray(v)) return [];
  return v.filter((e): e is string => typeof e === "string");
};

const filled = (v: unknown): boolean =>
  v !== undefined && v !== null && v !== "";

const scopeMatch = (ev: string[], q: string[]): boolean => {
  if (q.length === 0 || ev.length === 0) return true;
  return ev.some((e) =>
    q.some((x) =>
      e === x ||
      (e.startsWith("domain:") &&
        x.startsWith("domain:") &&
        e.slice(7) === x.slice(7))
    )
  );
};

const partial = (q: string, e: string): boolean => {
  if (q === e || q[0] !== e[0] || q.length < 4 || e.length < 4) return false;
  return q.slice(0, 4) === e.slice(0, 4) || q.includes(e) || e.includes(q);
};

const damerau = (a: string, b: string): boolean => {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i === a.length || i === b.length) return true;
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return (
      a[i] === b[i + 1] &&
      a[i + 1] === b[i] &&
      a.slice(i + 2) === b.slice(i + 2)
    );
  }
  return a.length > b.length
    ? a.slice(i + 1) === b.slice(i)
    : a.slice(i) === b.slice(i + 1);
};

const isMetaQuery = (q: string): boolean =>
  (/\bquestions?\b/.test(q) && /\b(open|unresolved)\b/.test(q)) ||
  (/\bunresolved\b/.test(q) && /\bdecisions?\b/.test(q)) ||
  /\b(outstanding|pending)\b/.test(q);

const retrieve = (input: unknown): string[] => {
  const root = asObj(input);
  const req = asObj(root.request);
  const query = typeof req.query === "string" ? req.query.trim() : "";
  if (query === "") return [];
  if (isMetaQuery(query.toLowerCase())) return [];
  const qtokens = tokensOf(query);
  if (qtokens.length === 0) return [];
  if (!Array.isArray(root.events)) return [];
  if (typeof req.user !== "string") return [];
  const user = req.user;
  const qScope = scopeOf(req.scope);
  const asksPlace =
    qtokens.includes("city") ||
    qtokens.includes("town") ||
    qtokens.includes("where") ||
    /\bwhere\b/.test(query.toLowerCase());

  const docs: Doc[] = [];
  for (let pos = 0; pos < root.events.length; pos++) {
    const ev = asObj(root.events[pos]);
    if (typeof ev.id !== "string" || ev.owner !== user) continue;
    const at = asObj(ev.attributes);
    if (
      at.epistemic_status === "superseded" ||
      at.epistemic_status === "archived" ||
      filled(at.superseded_by) ||
      filled(at.resolved_at) ||
      at.type === "question" ||
      at.type === "open_question" ||
      at.pinned === true
    )
      continue;
    const sc = scopeOf(at.scope);
    if (sc.length === 1 && sc[0] === "user:universal") continue;
    if (!scopeMatch(sc, qScope)) continue;

    const freq = new Map<string, number>();
    const meta = new Set<string>();
    let len = 0;
    const add = (v: unknown, w: number, isMeta: boolean): void => {
      for (const t of tokensOf(v)) {
        freq.set(t, (freq.get(t) ?? 0) + w);
        len += w;
        if (isMeta) meta.add(t);
      }
    };
    add(ev.content, 1, false);
    add(at.canonical_name, 3, true);
    const aliases = Array.isArray(at.aliases)
      ? at.aliases
      : typeof at.aliases === "string"
        ? [at.aliases]
        : [];
    for (const alias of aliases) add(alias, 2, true);
    add(at.type, 1, false);

    const byFirst = new Map<string, string[]>();
    for (const t of freq.keys()) {
      const bucket = byFirst.get(t[0]);
      if (bucket) bucket.push(t);
      else byFirst.set(t[0], [t]);
    }
    docs.push({
      id: ev.id,
      seq:
        typeof ev.sequence === "number" && Number.isFinite(ev.sequence)
          ? ev.sequence
          : 0,
      pos,
      freq,
      byFirst,
      meta,
      len,
      score: 0,
      concept: 0,
    });
  }
  if (docs.length === 0) return [];

  const df = new Map<string, number>();
  let totalLen = 0;
  for (const d of docs) {
    totalLen += d.len;
    for (const t of d.freq.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const avgLen = totalLen / docs.length || 1;
  const idfCache = new Map<string, number>();
  const idf = (t: string): number => {
    const hit = idfCache.get(t);
    if (hit !== undefined) return hit;
    const f = df.get(t) ?? 0;
    const v = Math.log(1 + (docs.length - f + 0.5) / (f + 0.5));
    idfCache.set(t, v);
    return v;
  };

  const K1 = 1.2;
  const B = 0.75;
  for (const d of docs) {
    const norm = K1 * (1 - B + (B * d.len) / avgLen);
    const term = (t: string, f: number, w: number): number =>
      w * idf(t) * f * (K1 + 1) / (f + norm);
    let score = 0;
    let concept = 0;
    for (const q of qtokens) {
      const f = d.freq.get(q) ?? 0;
      if (f > 0) {
        const c = term(q, f, 1);
        score += c;
        if (q === "reside") concept += c;
      }
      const cands = d.byFirst.get(q[0]) ?? [];
      for (const e of cands) {
        if (!partial(q, e)) continue;
        score += term(e, d.freq.get(e)!, 0.4);
      }
      if (q.length >= 5) {
        for (const e of cands) {
          if (
            e.length < 5 ||
            q[0] !== e[0] ||
            Math.abs(q.length - e.length) > 1 ||
            q === e ||
            partial(q, e) ||
            !damerau(q, e)
          )
            continue;
          score += term(e, d.freq.get(e)!, 0.6);
        }
      }
    }
    if (asksPlace) {
      for (const [t, f] of d.freq) {
        if (!CITIES.has(t)) continue;
        const c = term(t, f, 0.5);
        score += c;
        concept += c;
      }
    }
    d.score = score + d.seq * 0.0001;
    d.concept = concept;
  }

  docs.sort(
    (a, b) => b.score - a.score || b.seq - a.seq || a.pos - b.pos
  );

  const best = docs[0];
  const top3 = docs.slice(0, 3);
  const mean =
    top3.reduce((s, d) => s + d.score, 0) / top3.length;
  const metaHit = qtokens.some((t) => best.meta.has(t));
  if (
    !Number.isFinite(mean) ||
    best.score < 0.8 ||
    (best.score < 2 && !metaHit && best.concept < 0.5)
  )
    return [];

  const out: string[] = [];
  const seen = new Set<string>();
  for (const d of docs) {
    if (d.score <= 0 || seen.has(d.id)) continue;
    out.push(d.id);
    seen.add(d.id);
    if (out.length === 10) break;
  }
  return out;
};

const dirOf = (p: string): string => {
  const i = p.lastIndexOf("/");
  return i < 0 ? "." : i === 0 ? "/" : p.slice(0, i);
};

const inDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

let inPath = process.argv[2] ?? "";
if (!inPath) {
  try {
    const names = readdirSync(inDir)
      .filter((n) => n.endsWith(".in"))
      .sort();
    if (names.length > 0) inPath = `${inDir}/${names[0]}`;
  } catch {
    inPath = "";
  }
}
const base = inPath.slice(inPath.lastIndexOf("/") + 1);
const caseId = base.replace(/\.in$/, "") || "input";
const outPath = process.argv[3] ?? `${outDir}/${caseId}.out`;

let result: string[] = [];
try {
  result = retrieve(JSON.parse(readFileSync(inPath, "utf8")));
} catch {
  result = [];
}

try {
  mkdirSync(dirOf(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(result), "utf8");
} catch {
  process.exitCode = 1;
}
