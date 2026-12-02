import * as fs from "node:fs";

type JsonObject = Record<string, unknown>;

interface Document {
  id: string;
  sequence: number;
  index: number;
  frequencies: Map<string, number>;
  tokensByInitial: Map<string, string[]>;
  metadataTokens: Set<string>;
  length: number;
  score: number;
  conceptScore: number;
}

const STOPWORDS = new Set(
  (
    "the a an and or of to in on for is are was were it its this that " +
    "with by as at from be have has had do does did not no my your his her " +
    "their our i you he she we they me him us them what which who whom when " +
    "where why how can could should would will shall may might must if then " +
    "than so such into over under between through during before after about " +
    "against per via etc"
  ).split(" ")
);

const RESIDENCE = new Set(
  (
    "live lives lived living moved moves moving relocated relocates " +
    "relocating based resides residing resided settled settling"
  ).split(" ")
);

const CITIES = new Set(
  (
    "lisbon london paris berlin madrid rome amsterdam vienna dublin stockholm " +
    "oslo helsinki copenhagen warsaw prague budapest athens tokyo osaka kyoto " +
    "seoul beijing shanghai singapore hongkong bangkok mumbai delhi bangalore " +
    "sydney melbourne toronto vancouver montreal newyork losangeles " +
    "sanfrancisco chicago boston seattle austin denver miami atlanta houston " +
    "dallas portland nairobi lagos cairo johannesburg capetown mexicocity " +
    "saopaulo riodejaneiro buenosaires santiago lima bogota jakarta " +
    "kualalumpur manila hanoi taipei auckland wellington zurich geneva " +
    "brussels munich hamburg barcelona valencia seville porto edinburgh " +
    "glasgow manchester birmingham leeds lyon marseille nice naples milan " +
    "turin florence venice krakow gdansk rotterdam utrecht ghent antwerp " +
    "luxembourg reykjavik tallinn riga vilnius sofia bucharest belgrade " +
    "zagreb ljubljana bratislava kyiv moscow petersburg istanbul ankara " +
    "telaviv jerusalem dubai abudhabi doha riyadh jeddah tehran baghdad " +
    "karachi lahore islamabad dhaka colombo kathmandu yangon phnompenh " +
    "vientiane hochi hanoi"
  ).split(" ")
);

function object(value: unknown): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonObject
    : {};
}

function tokenize(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value.toLowerCase().split(/[^a-z0-9]+/).filter(
    token => token.length >= 2 && !STOPWORDS.has(token)
  ).map(token => RESIDENCE.has(token) ? "reside" : token);
}

function normalizeScope(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function isPopulated(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

function sharesScope(eventScope: string[], queryScope: string[]): boolean {
  if (queryScope.length === 0 || eventScope.length === 0) return true;
  return eventScope.some(eventEntry => queryScope.some(queryEntry => {
    if (eventEntry === queryEntry) return true;
    return eventEntry.startsWith("domain:") &&
      queryEntry.startsWith("domain:") &&
      eventEntry.slice(7) === queryEntry.slice(7);
  }));
}

function partialMatch(queryToken: string, eventToken: string): boolean {
  if (queryToken === eventToken || queryToken[0] !== eventToken[0]) {
    return false;
  }
  if (queryToken.length < 4 || eventToken.length < 4) return false;
  return queryToken.slice(0, 4) === eventToken.slice(0, 4) ||
    queryToken.includes(eventToken) ||
    eventToken.includes(queryToken);
}

function damerau1(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let index = 0;
  while (index < a.length && index < b.length && a[index] === b[index]) {
    index++;
  }
  if (index === a.length || index === b.length) return true;
  if (a.length === b.length) {
    return a.slice(index + 1) === b.slice(index + 1) ||
      (
        a[index] === b[index + 1] &&
        a[index + 1] === b[index] &&
        a.slice(index + 2) === b.slice(index + 2)
      );
  }
  return a.length > b.length
    ? a.slice(index + 1) === b.slice(index)
    : a.slice(index) === b.slice(index + 1);
}

function retrieve(input: unknown): string[] {
  const root = object(input);
  const request = object(root.request);
  const query = typeof request.query === "string" ? request.query.trim() : "";
  if (query === "") return [];
  const lowerQuery = query.toLowerCase();
  if (
    (
      /\bquestions?\b/.test(lowerQuery) &&
      /\b(open|unresolved)\b/.test(lowerQuery)
    ) ||
    (
      /\bunresolved\b/.test(lowerQuery) &&
      /\bdecisions?\b/.test(lowerQuery)
    ) ||
    /\b(outstanding|pending)\b/.test(lowerQuery)
  ) return [];

  const queryTokens = tokenize(query);
  if (queryTokens.length === 0 || !Array.isArray(root.events)) return [];
  if (typeof request.user !== "string") return [];

  const hasLocationQuery = queryTokens.some(
    token => token === "city" || token === "town" || token === "where"
  ) || /\bwhere\b/.test(lowerQuery);
  const queryScope = normalizeScope(request.scope);
  const documents: Document[] = [];

  for (let index = 0; index < root.events.length; index++) {
    const event = object(root.events[index]);
    if (typeof event.id !== "string" || event.owner !== request.user) continue;

    const attributes = object(event.attributes);
    if (
      attributes.epistemic_status === "superseded" ||
      attributes.epistemic_status === "archived" ||
      isPopulated(attributes.superseded_by) ||
      isPopulated(attributes.resolved_at) ||
      attributes.type === "question" ||
      attributes.type === "open_question" ||
      attributes.pinned === true
    ) {
      continue;
    }

    const scope = normalizeScope(attributes.scope);
    if (scope.length === 1 && scope[0] === "user:universal") continue;
    if (!sharesScope(scope, queryScope)) continue;

    const frequencies = new Map<string, number>();
    const metadataTokens = new Set<string>();
    let length = 0;

    function addField(value: unknown, weight: number, metadata: boolean): void {
      for (const token of tokenize(value)) {
        frequencies.set(token, (frequencies.get(token) ?? 0) + weight);
        length += weight;
        if (metadata) metadataTokens.add(token);
      }
    }

    addField(event.content, 1, false);
    addField(attributes.canonical_name, 3, true);
    const aliases = Array.isArray(attributes.aliases)
      ? attributes.aliases
      : typeof attributes.aliases === "string"
        ? [attributes.aliases]
        : [];
    for (const alias of aliases) addField(alias, 2, true);
    addField(attributes.type, 1, false);

    const tokensByInitial = new Map<string, string[]>();
    for (const token of frequencies.keys()) {
      const initial = token[0];
      const bucket = tokensByInitial.get(initial);
      if (bucket) bucket.push(token);
      else tokensByInitial.set(initial, [token]);
    }

    documents.push({
      id: event.id,
      sequence: typeof event.sequence === "number" &&
          Number.isFinite(event.sequence)
        ? event.sequence
        : 0,
      index,
      frequencies,
      tokensByInitial,
      metadataTokens,
      length,
      score: 0,
      conceptScore: 0
    });
  }

  if (documents.length === 0) return [];

  const documentFrequency = new Map<string, number>();
  let totalLength = 0;
  for (const document of documents) {
    totalLength += document.length;
    for (const token of document.frequencies.keys()) {
      documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
    }
  }

  const averageLength = totalLength / documents.length || 1;
  const inverseFrequency = new Map<string, number>();
  function idf(token: string): number {
    const cached = inverseFrequency.get(token);
    if (cached !== undefined) return cached;
    const frequency = documentFrequency.get(token) ?? 0;
    const value = Math.log(
      1 + (documents.length - frequency + 0.5) / (frequency + 0.5)
    );
    inverseFrequency.set(token, value);
    return value;
  }

  const k1 = 1.2;
  const b = 0.75;
  for (const document of documents) {
    const normalization = k1 *
      (1 - b + b * document.length / averageLength);
    let score = 0;
    let conceptScore = 0;

    for (const queryToken of queryTokens) {
      const exactFrequency = document.frequencies.get(queryToken) ?? 0;
      if (exactFrequency > 0) {
        const contribution = idf(queryToken) * exactFrequency * (k1 + 1) /
          (exactFrequency + normalization);
        score += contribution;
        if (queryToken === "reside") conceptScore += contribution;
      }

      const candidates = document.tokensByInitial.get(queryToken[0]) ?? [];
      for (const eventToken of candidates) {
        if (!partialMatch(queryToken, eventToken)) continue;
        const frequency = document.frequencies.get(eventToken)!;
        score += 0.4 * idf(eventToken) * frequency * (k1 + 1) /
          (frequency + normalization);
      }

      if (queryToken.length >= 5) {
        for (const eventToken of candidates) {
          if (
            eventToken.length < 5 ||
            queryToken[0] !== eventToken[0] ||
            Math.abs(queryToken.length - eventToken.length) > 1 ||
            queryToken === eventToken ||
            partialMatch(queryToken, eventToken) ||
            !damerau1(queryToken, eventToken)
          ) continue;
          const frequency = document.frequencies.get(eventToken)!;
          score += 0.6 * idf(eventToken) * frequency * (k1 + 1) /
            (frequency + normalization);
        }
      }
    }

    if (hasLocationQuery) {
      for (const [cityToken, frequency] of document.frequencies) {
        if (!CITIES.has(cityToken)) continue;
        const contribution = 0.5 * idf(cityToken) * frequency * (k1 + 1) /
          (frequency + normalization);
        score += contribution;
        conceptScore += contribution;
      }
    }

    document.score = score + document.sequence * 0.0001;
    document.conceptScore = conceptScore;
  }

  documents.sort((left, right) =>
    right.score - left.score ||
    right.sequence - left.sequence ||
    left.index - right.index
  );

  const bestDocument = documents[0];
  const best = bestDocument.score;
  const bestDocumentConcept = bestDocument.conceptScore;
  const topThree = documents.slice(0, 3);
  const mean = topThree.reduce((sum, document) => sum + document.score, 0) /
    topThree.length;
  const hasMetadataMatch = queryTokens.some(
    token => bestDocument.metadataTokens.has(token)
  );

  if (!Number.isFinite(mean) || best < 0.8 || (best < 2 && !hasMetadataMatch && bestDocumentConcept < 0.5)) {
    return [];
  }

  const result: string[] = [];
  const seen = new Set<string>();
  for (const document of documents) {
    if (document.score <= 0 || seen.has(document.id)) continue;
    result.push(document.id);
    seen.add(document.id);
    if (result.length === 10) break;
  }
  return result;
}

function parentDirectory(path: string): string {
  const separator = path.lastIndexOf("/");
  if (separator < 0) return ".";
  return separator === 0 ? "/" : path.slice(0, separator);
}

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

let inputPath = process.argv[2] ?? "";
if (!inputPath) {
  try {
    const names = fs.readdirSync(inputDir).filter(name => name.endsWith(".in"));
    names.sort();
    if (names.length > 0) inputPath = `${inputDir}/${names[0]}`;
  } catch {
    inputPath = "";
  }
}

const basename = inputPath.slice(inputPath.lastIndexOf("/") + 1);
const caseId = basename.replace(/\.in$/, "") || "input";
const outputPath = process.argv[3] ?? `${outputDir}/${caseId}.out`;

let result: string[] = [];
try {
  const input = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  result = retrieve(input);
} catch {
  result = [];
}

try {
  fs.mkdirSync(parentDirectory(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(result), "utf8");
} catch {
  process.exitCode = 1;
}
