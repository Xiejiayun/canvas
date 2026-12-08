import type { CanvasFrame, Prototype } from "./model";

export type CanvasSearchResultKind = "frame" | "surface" | "page" | "object";

export interface CanvasSearchResult {
  id: string;
  kind: CanvasSearchResultKind;
  title: string;
  detail: string;
  prototypeId?: string;
  frameId?: string;
  pageId?: string;
  objectId?: string;
  bookmarked: boolean;
  searchText: string;
  normalizedTitle?: string;
}

const WHITESPACE_RE = /\s+/gu;
const DIACRITIC_RE = /\p{Diacritic}/gu;
const SEARCH_COLLATOR = new Intl.Collator();

interface SearchIndexEntry {
  result: CanvasSearchResult;
  normalizedTitle: string;
  sortKeyTitle: string;
  sortKeyId: string;
  asciiTitle: boolean;
  asciiId: boolean;
}

interface CompiledSearchIndex {
  entries: SearchIndexEntry[];
  /** 3-char gram index for arbitrary substring acceleration on large indexes. */
  trigramPostings: Map<string, number[]>;
  /** 3-char gram index on normalizedTitle ONLY for fast prefix/includes title lookup. */
  titleTrigramPostings: Map<string, number[]>;
  /** 3-char prefix index on normalizedTitle (keys are `normalizedTitle.slice(0, 3)`) for O(1) prefix-bucket lookup! */
  titlePrefixPostings: Map<string, number[]>;
  /** Bucketed index of bookmarked entries (subset of `entries`) in canonical tie-break order. */
  bookmarkedIndices: number[];
  /** Quick lookup map for exact normalized titles -> entry indices in canonical order. */
  exactTitleIndex: Map<string, number[]>;
}

const compiledIndexCache = new WeakMap<readonly CanvasSearchResult[], CompiledSearchIndex>();

function isSimpleAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code > 126) return false;
  }
  return true;
}

function isAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 127) return false;
  }
  return true;
}

function normalized(value: string): string {
  if (isAscii(value)) {
    return value.toLowerCase().replace(WHITESPACE_RE, " ").trim();
  }
  return value.normalize("NFKD").toLocaleLowerCase().replaceAll(DIACRITIC_RE, "").replaceAll(WHITESPACE_RE, " ").trim();
}

function compareStrings(left: string, right: string): number {
  if (left === right) return 0;
  return SEARCH_COLLATOR.compare(left, right);
}

function compareEntries(le: SearchIndexEntry, re: SearchIndexEntry): number {
  if (le.result.title !== re.result.title) {
    if (le.asciiTitle && re.asciiTitle) {
      if (le.sortKeyTitle !== re.sortKeyTitle) return le.sortKeyTitle < re.sortKeyTitle ? -1 : 1;
      return le.result.title < re.result.title ? -1 : 1;
    }
    const titleCmp = compareStrings(le.result.title, re.result.title);
    if (titleCmp !== 0) return titleCmp;
  }
  if (le.asciiId && re.asciiId) {
    if (le.sortKeyId !== re.sortKeyId) return le.sortKeyId < re.sortKeyId ? -1 : 1;
    return le.result.id < re.result.id ? -1 : 1;
  }
  return compareStrings(le.result.id, re.result.id);
}

function compileSearchIndex(index: readonly CanvasSearchResult[]): CompiledSearchIndex {
  const existing = compiledIndexCache.get(index);
  if (existing !== undefined) return existing;

  const len = index.length;
  const entries = new Array<SearchIndexEntry>(len);
  for (let i = 0; i < len; i++) {
    const item = index[i]!;
    const asciiTitle = isSimpleAscii(item.title);
    const asciiId = isSimpleAscii(item.id);
    const normalizedTitle = item.normalizedTitle ?? normalized(item.title);
    entries[i] = {
      result: item,
      normalizedTitle,
      sortKeyTitle: asciiTitle ? item.title.toLowerCase() : item.title,
      sortKeyId: asciiId ? item.id.toLowerCase() : item.id,
      asciiTitle,
      asciiId,
    };
  }
  // Pre-sort entries in canonical (title, id) tie-break order once so every search
  // query visits candidates already sorted by tie-break order (0 sorting at query time!).
  entries.sort(compareEntries);

  const trigramPostings = new Map<string, number[]>();
  const titleTrigramPostings = new Map<string, number[]>();
  const titlePrefixPostings = new Map<string, number[]>();
  const bookmarkedIndices: number[] = [];
  const exactTitleIndex = new Map<string, number[]>();
  const seenTrigrams = new Set<string>();

  for (let i = 0; i < len; i++) {
    const entry = entries[i]!;
    if (entry.result.bookmarked) bookmarkedIndices.push(i);
    const normTitle = entry.normalizedTitle;
    let exactList = exactTitleIndex.get(normTitle);
    if (exactList === undefined) { exactList = []; exactTitleIndex.set(normTitle, exactList); }
    exactList.push(i);
    if (len >= 128) {
      if (normTitle.length >= 3) {
        const prefix3 = normTitle.slice(0, 3);
        let pList = titlePrefixPostings.get(prefix3);
        if (pList === undefined) { pList = []; titlePrefixPostings.set(prefix3, pList); }
        pList.push(i);

        seenTrigrams.clear();
        for (let pos = 0; pos <= normTitle.length - 3; pos++) {
          const gram = normTitle.slice(pos, pos + 3);
          if (seenTrigrams.has(gram)) continue;
          seenTrigrams.add(gram);
          let list = titleTrigramPostings.get(gram);
          if (list === undefined) { list = []; titleTrigramPostings.set(gram, list); }
          list.push(i);
        }
      }
      const text = entry.result.searchText;
      const textLen = text.length;
      if (textLen < 3) continue;
      seenTrigrams.clear();
      for (let pos = 0; pos <= textLen - 3; pos++) {
        const gram = text.slice(pos, pos + 3);
        if (gram.indexOf(" ") !== -1) continue;
        if (seenTrigrams.has(gram)) continue;
        seenTrigrams.add(gram);
        let list = trigramPostings.get(gram);
        if (list === undefined) { list = []; trigramPostings.set(gram, list); }
        list.push(i);
      }
    }
  }

  const compiled: CompiledSearchIndex = {
    entries,
    trigramPostings,
    titleTrigramPostings,
    titlePrefixPostings,
    bookmarkedIndices,
    exactTitleIndex,
  };
  compiledIndexCache.set(index, compiled);
  return compiled;
}

function result(input: Omit<CanvasSearchResult, "searchText" | "normalizedTitle">, aliases: string[] = []): CanvasSearchResult {
  const normalizedTitle = normalized(input.title);
  const parts = aliases.length === 0
    ? `${input.title} ${input.detail}`
    : `${input.title} ${input.detail} ${aliases.join(" ")}`;
  return { ...input, searchText: normalized(parts), normalizedTitle };
}

export function buildCanvasSearchIndex(prototypes: Prototype[], frames: CanvasFrame[]): CanvasSearchResult[] {
  const frameById = new Map(frames.map((frame) => [frame.id, frame]));
  const index: CanvasSearchResult[] = frames.map((frame) => result({
    id: `frame:${frame.id}`,
    kind: "frame",
    title: frame.name,
    detail: `${frame.childElementIds.length} surfaces${frame.collapsed ? " · collapsed" : ""}`,
    frameId: frame.id,
    bookmarked: frame.bookmarked,
  }, ["frame group section"]));
  for (const prototype of prototypes) {
    const frame = prototype.frameId === undefined ? undefined : frameById.get(prototype.frameId);
    index.push(result({
      id: `surface:${prototype.id}`,
      kind: "surface",
      title: prototype.title,
      detail: `${prototype.kind} · v${prototype.version}${frame === undefined ? "" : ` · ${frame.name}`}`,
      prototypeId: prototype.id,
      ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
      bookmarked: prototype.bookmarked === true,
    }, [prototype.variantModelRoute?.displayName ?? "", "artifact prototype surface"]));
    if (prototype.kind === "mobile" || prototype.kind === "web") {
      for (const page of prototype.pages) {
        index.push(result({
          id: `page:${prototype.id}:${page.id}`,
          kind: "page",
          title: page.name,
          detail: `${prototype.title} · page`,
          prototypeId: prototype.id,
          ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
          pageId: page.id,
          bookmarked: false,
        }, [prototype.title, prototype.kind]));
        for (const node of page.nodes) {
          index.push(result({
            id: `object:${prototype.id}:${page.id}:${node.id}`,
            kind: "object",
            title: node.text ?? node.alt ?? node.label,
            detail: `${prototype.title} · ${page.name} · ${node.kind}`,
            prototypeId: prototype.id,
            ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
            pageId: page.id,
            objectId: node.id,
            bookmarked: false,
          }, [node.label, node.alt ?? "", node.controlType ?? "", node.kind]));
        }
      }
    } else if (prototype.kind === "diagram") {
      for (const node of prototype.nodes) {
        index.push(result({
          id: `object:${prototype.id}:${node.id}`,
          kind: "object",
          title: node.label,
          detail: `${prototype.title} · ${node.semanticType}`,
          prototypeId: prototype.id,
          ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
          objectId: node.id,
          bookmarked: false,
        }, [node.semanticType, prototype.diagramType]));
      }
      for (const edge of prototype.edges) {
        if (edge.label === undefined) continue;
        index.push(result({
          id: `object:${prototype.id}:${edge.id}`,
          kind: "object",
          title: edge.label,
          detail: `${prototype.title} · ${edge.kind} edge`,
          prototypeId: prototype.id,
          ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
          objectId: edge.id,
          bookmarked: false,
        }));
      }
    } else if (prototype.kind === "blank") {
      for (const node of prototype.nodes) {
        index.push(result({
          id: `object:${prototype.id}:${node.id}`,
          kind: "object",
          title: node.text ?? node.alt ?? node.label,
          detail: `${prototype.title} · ${node.kind}`,
          prototypeId: prototype.id,
          ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
          objectId: node.id,
          bookmarked: false,
        }, [node.label, node.alt ?? "", node.kind]));
      }
    }
  }
  return index;
}

export function searchCanvas(index: readonly CanvasSearchResult[], query: string, limit = 50): CanvasSearchResult[] {
  const maxResults = Math.max(0, limit);
  if (maxResults === 0 || index.length === 0) return [];
  const needle = normalized(query);
  if (needle.length === 0) return [];
  const tokens = needle.includes(" ") ? needle.split(" ") : [needle];
  const tokenCount = tokens.length;

  const compiled = compileSearchIndex(index);
  const { entries, trigramPostings, titleTrigramPostings, titlePrefixPostings, bookmarkedIndices, exactTitleIndex } = compiled;

  // Quick negative-rejection check BEFORE doing any bucket allocation or bookmark scanning:
  // Every token with length >= 3 MUST appear in `trigramPostings` for ANY entry to match!
  // Note: for tokens with length < 3 (e.g. "5"), `trigramPostings` skips spaces, so check only tokens >= 3.
  if (trigramPostings.size > 0) {
    for (let t = 0; t < tokenCount; t++) {
      const tok = tokens[t]!;
      if (tok.length < 3) continue;
      if (!trigramPostings.has(tok.slice(0, 3))) return [];
      if (tok.length > 3 && !trigramPostings.has(tok.slice(tok.length - 3))) return [];
    }
  }

  // Fast path: when we have a title trigram index AND `needle.length >= 3`, we can resolve
  // title-level matches (exact, prefix, includes) directly from `titleTrigramPostings` first!
  // If title-level matches don't even exist, we skip directly to body matches (buckets 6/7)
  // AND stop scanning body matches as soon as we collect `maxResults` items!
  const firstToken = tokens[0]!;
  const buckets: CanvasSearchResult[][] = [[], [], [], [], [], [], [], []];

  // Resolve title-match upper bound via `titleTrigramPostings` when indexed and needle >= 3 chars:
  // Any entry whose `normalizedTitle` contains `needle` MUST contain all trigrams of `needle`.
  let titleCandidates: number[] | undefined;
  let titleNarrowed = false;
  if (titleTrigramPostings.size > 0 && needle.length >= 3) {
    titleNarrowed = true;
    const g0 = needle.slice(0, 3);
    const p0 = titleTrigramPostings.get(g0);
    if (p0 === undefined) {
      titleCandidates = [];
    } else {
      let shortest: number[] = p0;
      if (needle.length > 3) {
        const gEnd = needle.slice(needle.length - 3);
        if (gEnd !== g0) {
          const pEnd = titleTrigramPostings.get(gEnd);
          if (pEnd === undefined) { titleCandidates = []; }
          else if (pEnd.length < shortest.length) shortest = pEnd;
        }
        if (titleCandidates === undefined && needle.length >= 6) {
          const mid = (needle.length - 3) >> 1;
          const gMid = needle.slice(mid, mid + 3);
          if (gMid !== g0) {
            const pMid = titleTrigramPostings.get(gMid);
            if (pMid === undefined) { titleCandidates = []; }
            else if (pMid.length < shortest.length) shortest = pMid;
          }
        }
      }
      if (titleCandidates === undefined) {
        // Using the single shortest title-trigram posting list avoids O(N) array intersection
        // and still preserves exact ascending canonical tie-break order!
        titleCandidates = shortest;
      }
    }
  }

  // Fast two-phase path when title candidates are narrowed AND bookmarks are small:
  const exactList = exactTitleIndex.get(needle);
  // Check if any exact title match exists even when needle's last trigram was absent from `titleCandidates`
  // (should never happen because exactTitleIndex and titleTrigramPostings both come from `entries`).
  if (titleNarrowed && titleCandidates !== undefined && bookmarkedIndices.length < 64) {
    let seenTitleSet: Set<number> | undefined;
    // Check exact-title matches in O(1) first via `exactTitleIndex`
    if (exactList !== undefined) {
      for (let i = 0; i < exactList.length; i++) {
        const idx = exactList[i]!;
        const entry = entries[idx]!;
        const candidate = entry.result;
        (seenTitleSet ??= new Set()).add(idx);
        const bucketIdx = candidate.bookmarked ? 0 : 1;
        if (buckets[bucketIdx]!.length < maxResults) buckets[bucketIdx]!.push(candidate);
      }
    }
    const exactTotal = buckets[0]!.length + buckets[1]!.length;
    if (exactTotal < maxResults) {
      // Quick check: the two-phase fast path assumes every title match has already been seen.
      // Check bookmarked entries FIRST only when bookmarkedIndices.length < 64.
      for (let bi = 0; bi < bookmarkedIndices.length; bi++) {
        const idx = bookmarkedIndices[bi]!;
        if (seenTitleSet !== undefined && seenTitleSet.has(idx)) continue;
        const entry = entries[idx]!;
        const title = entry.normalizedTitle;
        let base: number;
        if (title.startsWith(needle)) base = 1;
        else if (title.includes(needle)) base = 2;
        else continue;
        (seenTitleSet ??= new Set()).add(idx);
        const bucketIdx = base << 1; // 2 or 4
        if (buckets[bucketIdx]!.length < maxResults) buckets[bucketIdx]!.push(entry.result);
      }

      let bestTitleCutoff = 5;
      let upperTitleCount = buckets[0]!.length + buckets[1]!.length + buckets[2]!.length + buckets[4]!.length;
      while (bestTitleCutoff > 1 && upperTitleCount >= maxResults) {
        bestTitleCutoff--;
        upperTitleCount = 0;
        for (let b = 0; b < bestTitleCutoff; b++) upperTitleCount += buckets[b]!.length;
      }

      if (bestTitleCutoff >= 3) {
        const prefixCandidates = titlePrefixPostings.get(needle.slice(0, 3));
        const needPrefix = maxResults - (buckets[0]!.length + buckets[1]!.length + buckets[2]!.length);
        if (prefixCandidates !== undefined && needPrefix > 0) {
          const b3 = buckets[3]!;
          for (let i = 0; i < prefixCandidates.length; i++) {
            const idx = prefixCandidates[i]!;
            if (seenTitleSet !== undefined && seenTitleSet.has(idx)) continue;
            const entry = entries[idx]!;
            const candidate = entry.result;
            if (candidate.bookmarked) continue;
            if (!entry.normalizedTitle.startsWith(needle)) continue;
            (seenTitleSet ??= new Set()).add(idx);
            b3.push(candidate);
            if (b3.length >= needPrefix) break;
          }
        }
        const needIncludes = maxResults - (buckets[0]!.length + buckets[1]!.length + buckets[2]!.length + buckets[3]!.length + buckets[4]!.length);
        if (needIncludes > 0 && bestTitleCutoff >= 5) {
          const b5 = buckets[5]!;
          for (let i = 0; i < titleCandidates.length; i++) {
            const idx = titleCandidates[i]!;
            if (seenTitleSet !== undefined && seenTitleSet.has(idx)) continue;
            const entry = entries[idx]!;
            const candidate = entry.result;
            if (candidate.bookmarked) continue;
            if (!entry.normalizedTitle.includes(needle)) continue;
            (seenTitleSet ??= new Set()).add(idx);
            b5.push(candidate);
            if (b5.length >= needIncludes) break;
          }
        }
      }
    }
    let titleTotal = 0;
    for (let b = 0; b < 6; b++) titleTotal += buckets[b]!.length;

    if (titleTotal < maxResults) {
      for (let bi = 0; bi < bookmarkedIndices.length; bi++) {
        const idx = bookmarkedIndices[bi]!;
        if (seenTitleSet !== undefined && seenTitleSet.has(idx)) continue;
        const entry = entries[idx]!;
        const candidate = entry.result;
        const searchText = candidate.searchText;
        if (searchText.indexOf(firstToken) === -1) continue;
        let allMatch = true;
        for (let t = 1; t < tokenCount; t++) {
          if (searchText.indexOf(tokens[t]!) === -1) { allMatch = false; break; }
        }
        if (!allMatch) continue;
        buckets[6]!.push(candidate);
        if (titleTotal + buckets[6]!.length >= maxResults) break;
      }
      const needBody = maxResults - titleTotal - buckets[6]!.length;
      if (needBody > 0) {
        // Lazily narrow body candidates via trigramPostings ONLY when Phase 1 didn't satisfy maxResults!
        let bodyCandidates: number[] | undefined;
        if (trigramPostings.size > 0) {
          let shortest: number[] | undefined;
          let impossible = false;
          for (let t = 0; t < tokenCount; t++) {
            const tok = tokens[t]!;
            if (tok.length < 3) continue;
            const g0 = tok.slice(0, 3);
            const p0 = trigramPostings.get(g0);
            if (p0 === undefined) { impossible = true; break; }
            if (shortest === undefined || p0.length < shortest.length) shortest = p0;
            if (tok.length > 3) {
              const gEnd = tok.slice(tok.length - 3);
              if (gEnd !== g0) {
                const pEnd = trigramPostings.get(gEnd);
                if (pEnd === undefined) { impossible = true; break; }
                if (pEnd.length < shortest.length) shortest = pEnd;
              }
              if (tok.length >= 6) {
                const mid = (tok.length - 3) >> 1;
                const gMid = tok.slice(mid, mid + 3);
                if (gMid !== g0 && gMid !== gEnd) {
                  const pMid = trigramPostings.get(gMid);
                  if (pMid === undefined) { impossible = true; break; }
                  if (pMid.length < shortest.length) shortest = pMid;
                }
              }
            }
          }
          bodyCandidates = impossible ? [] : shortest;
        }
        const bucket7 = buckets[7]!;
        const scanLen = bodyCandidates !== undefined ? bodyCandidates.length : entries.length;
        for (let s = 0; s < scanLen; s++) {
          const idx = bodyCandidates !== undefined ? bodyCandidates[s]! : s;
          if (seenTitleSet !== undefined && seenTitleSet.has(idx)) continue;
          const entry = entries[idx]!;
          const candidate = entry.result;
          if (candidate.bookmarked) continue;
          const searchText = candidate.searchText;
          if (searchText.indexOf(firstToken) === -1) continue;
          let allMatch = true;
          for (let t = 1; t < tokenCount; t++) {
            if (searchText.indexOf(tokens[t]!) === -1) { allMatch = false; break; }
          }
          if (!allMatch) continue;
          bucket7.push(candidate);
          if (bucket7.length >= needBody) break;
        }
      }
    }

    const out: CanvasSearchResult[] = [];
    for (let b = 0; b < 8 && out.length < maxResults; b++) {
      const bucket = buckets[b]!;
      const remaining = maxResults - out.length;
      const take = bucket.length < remaining ? bucket.length : remaining;
      for (let i = 0; i < take; i++) out.push(bucket[i]!);
    }
    return out;
  }

  // General path (small indexes or 1-2 char queries): single scan in canonical tie-break order.
  const exactMatches = exactTitleIndex.get(needle);
  const seededExact = exactMatches !== undefined && exactMatches.length > 0;
  let bestCutoffBucket = 7;
  let upperCount = 0;

  const scanCount = entries.length;
  for (let s = 0; s < scanCount; s++) {
    const entry = entries[s]!;
    const candidate = entry.result;
    const searchText = candidate.searchText;
    if (searchText.indexOf(firstToken) === -1) continue;
    let allMatch = true;
    for (let t = 1; t < tokenCount; t++) {
      if (searchText.indexOf(tokens[t]!) === -1) { allMatch = false; break; }
    }
    if (!allMatch) continue;
    const title = entry.normalizedTitle;
    const base = seededExact && title === needle ? 0 : title.startsWith(needle) ? 1 : title.includes(needle) ? 2 : 3;
    const bucketIdx = (base << 1) | (candidate.bookmarked ? 0 : 1);
    if (bucketIdx > bestCutoffBucket) continue;
    const bucket = buckets[bucketIdx]!;
    if (bucket.length >= maxResults) continue;
    bucket.push(candidate);
    if (bucketIdx < bestCutoffBucket) {
      upperCount++;
      while (bestCutoffBucket > 0 && upperCount >= maxResults) {
        bestCutoffBucket--;
        upperCount = 0;
        for (let b = 0; b < bestCutoffBucket; b++) upperCount += buckets[b]!.length;
      }
    } else if (bucketIdx === 0 && bucket.length >= maxResults) {
      break;
    }
  }

  const out: CanvasSearchResult[] = [];
  for (let b = 0; b <= bestCutoffBucket && out.length < maxResults; b++) {
    const bucket = buckets[b]!;
    const remaining = maxResults - out.length;
    const take = bucket.length < remaining ? bucket.length : remaining;
    for (let i = 0; i < take; i++) out.push(bucket[i]!);
  }
  return out;
}
