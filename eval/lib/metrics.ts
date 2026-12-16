import type {
  AggregateMetrics,
  RegistryQuery,
  ScoredQueryRun,
  SearchRunRecord,
  Stratum,
} from "./types.ts";

export function spansOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

export function scoreRun(query: RegistryQuery, run: SearchRunRecord): ScoredQueryRun {
  if (query.id !== run.queryId) throw new Error(`Run does not match query: ${query.id}`);
  const { queryId, repeat, results, absent, costUsd, inputTokens, requests, wallMs, error } = run;
  const gold = query.gold.kind === "positive" ? query.gold : null;
  const fileIndex = gold ? results.findIndex(r => gold.files.includes(r.path)) : -1;
  const top10 = results.slice(0, 10);
  const required = gold?.requiredFiles ?? gold?.files;
  const paths = new Set(top10.map(r => r.path));

  // One index per label, not per file: multiple spans may cover the same label.
  const regions = gold?.regions ?? [];
  const hasRegions = regions.length > 0;
  const indices = regions.map(label => top10.findIndex(r =>
    r.path === label.path && spansOverlap(r.start, r.end, label.start, label.end),
  ));
  const regionHitsCount = indices.filter(index => index >= 0).length;
  return {
    queryId, repeat, repo: query.repo, stratum: query.stratum,
    isNegative: !gold,
    hasRegions,
    fileHit1: gold ? fileIndex === 0 : null,
    fileHit3: gold ? fileIndex >= 0 && fileIndex < 3 : null,
    fileMrr: gold ? (fileIndex >= 0 ? 1 / (fileIndex + 1) : 0) : null,
    requiredRecall: required?.length
      ? required.filter(file => paths.has(file)).length / required.length
      : null,
    regionHit1: hasRegions ? indices.includes(0) : null,
    regionHit3: hasRegions ? indices.some(index => index >= 0 && index < 3) : null,
    regionRecall10: hasRegions ? regionHitsCount / regions.length : null,
    regionHitsCount,
    regionTotalCount: regions.length,
    absentFlagged: absent,
    costUsd, inputTokens, requests, wallMs, error,
  };
}

function rate(hits: number, total: number) {
  return { hits, total, rate: total ? hits / total : 0 };
}

function mean(values: number[]) {
  return values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : 0;
}

export function aggregateMetrics(rows: readonly ScoredQueryRun[]): AggregateMetrics {
  // Average repeated draws within each unique queryId so adaptive repeats never
  // inflate one query's weight in accuracy, recall, cost, or latency aggregates.
  const byQuery = new Map<string, ScoredQueryRun[]>();
  for (const r of rows) {
    const group = byQuery.get(r.queryId);
    if (group) group.push(r);
    else byQuery.set(r.queryId, [r]);
  }
  const perQuery = [...byQuery.values()].map(group => {
    const first = group[0]!;
    return {
      isNegative: first.isNegative,
      hasRegions: first.hasRegions,
      hasError: group.some(r => r.error !== undefined),
      fileHit1: mean(group.map(r => (r.fileHit1 ? 1 : 0))),
      fileHit3: mean(group.map(r => (r.fileHit3 ? 1 : 0))),
      fileMrr: mean(group.map(r => r.fileMrr ?? 0)),
      regionHit1: mean(group.map(r => (r.regionHit1 ? 1 : 0))),
      regionHit3: mean(group.map(r => (r.regionHit3 ? 1 : 0))),
      regionHits: mean(group.map(r => r.regionHitsCount)),
      regionTotal: first.regionTotalCount,
      absentFlagged: mean(group.map(r => (r.absentFlagged ? 1 : 0))),
      costUsd: mean(group.map(r => r.costUsd)),
      inputTokens: mean(group.map(r => r.inputTokens)),
      requests: mean(group.map(r => r.requests)),
      wallMs: mean(group.map(r => r.wallMs)),
    };
  });
  const positive = perQuery.filter(r => !r.isNegative);
  const negative = perQuery.filter(r => r.isNegative);
  const regions = positive.filter(r => r.hasRegions);
  const times = perQuery.map(r => r.wallMs).sort((a, b) => a - b);
  const middle = (times.length - 1) / 2;
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  return {
    queries: perQuery.length,
    positiveQueries: positive.length,
    regionQueries: regions.length,
    negativeQueries: negative.length,
    errors: perQuery.filter(r => r.hasError).length,
    fileHit1: rate(sum(positive.map(r => r.fileHit1)), positive.length),
    fileHit3: rate(sum(positive.map(r => r.fileHit3)), positive.length),
    fileMrr: mean(positive.map(r => r.fileMrr)),
    regionHit1: rate(sum(regions.map(r => r.regionHit1)), regions.length),
    regionHit3: rate(sum(regions.map(r => r.regionHit3)), regions.length),
    regionRecall10: rate(sum(regions.map(r => r.regionHits)), sum(regions.map(r => r.regionTotal))),
    absenceFlagged: rate(sum(negative.map(r => r.absentFlagged)), negative.length),
    falseAbsence: rate(sum(positive.map(r => r.absentFlagged)), positive.length),
    meanCostUsd: mean(perQuery.map(r => r.costUsd)),
    meanInputTokens: mean(perQuery.map(r => r.inputTokens)),
    meanRequests: mean(perQuery.map(r => r.requests)),
    medianWallMs: mean(times.slice(Math.floor(middle), Math.ceil(middle) + 1)),
    p90WallMs: times[Math.ceil(times.length * 0.9) - 1] ?? 0,
  };
}

export function aggregateByStratum(rows: readonly ScoredQueryRun[]) {
  const result: Partial<Record<Stratum, AggregateMetrics>> = {};
  for (const stratum of new Set(rows.map(r => r.stratum)))
    result[stratum] = aggregateMetrics(rows.filter(r => r.stratum === stratum));
  return result;
}

type HitMetric = "regionHit1" | "fileHit1";
type Signs = { wins: number; losses: number; ties: number };

function hitsByQuery(rows: readonly ScoredQueryRun[], metric: HitMetric) {
  const queries = new Map<string, { stratum: Stratum; hits: number; repeats: number }>();
  for (const row of rows) {
    const hit = row[metric];
    if (row.isNegative || hit === null) continue;
    const q = queries.get(row.queryId) ?? { stratum: row.stratum, hits: 0, repeats: 0 };
    if (row.stratum !== q.stratum) throw new Error(`Inconsistent stratum: ${row.queryId}`);
    if (hit) q.hits++;
    q.repeats++;
    queries.set(row.queryId, q);
  }
  return queries;
}

// Under a fair coin, at least W wins is equivalent to at most L losses.
function binomialTail(wins: number, losses: number): number {
  const n = wins + losses;
  let combinations = 1n;
  let tail = 1n;
  for (let k = 1; k <= losses; k++) {
    combinations = combinations * BigInt(n - k + 1) / BigInt(k);
    tail += combinations;
  }
  return Number(tail) / 2 ** n;
}

export function pairedSignTest(
  baselineRows: readonly ScoredQueryRun[],
  candidateRows: readonly ScoredQueryRun[],
  metric: HitMetric,
) {
  const baseline = hitsByQuery(baselineRows, metric);
  const candidate = hitsByQuery(candidateRows, metric);
  const missingInCandidate = [...baseline.keys()].filter(id => !candidate.has(id));
  const missingInBaseline = [...candidate.keys()].filter(id => !baseline.has(id));
  if (missingInCandidate.length || missingInBaseline.length) {
    throw new Error(
      `Incomplete paired comparison for ${metric}: ` +
        `missingInCandidate=[${missingInCandidate.join(",")}], ` +
        `missingInBaseline=[${missingInBaseline.join(",")}]`,
    );
  }
  const total: Signs = { wins: 0, losses: 0, ties: 0 };
  const byStratum: Partial<Record<Stratum, Signs>> = {};
  for (const [id, a] of baseline) {
    const b = candidate.get(id)!;
    if (a.stratum !== b.stratum) throw new Error(`Inconsistent stratum: ${id}`);
    const delta = b.hits * a.repeats - a.hits * b.repeats;
    const sign = delta > 0 ? "wins" : delta < 0 ? "losses" : "ties";
    const group = byStratum[a.stratum] ??= { wins: 0, losses: 0, ties: 0 };
    group[sign]++;
    total[sign]++;
  }
  return {
    ...total,
    pValue: binomialTail(total.wins, total.losses),
    byStratum,
    noRegression: Object.values(byStratum).every(s => s.losses <= s.wins + 1),
  };
}

export function leaveOneRepoOutSplit<T extends { repo: string }>(items: readonly T[]) {
  return Array.from(new Set(items.map(item => item.repo)), heldOutRepo => ({
    heldOutRepo,
    train: items.filter(item => item.repo !== heldOutRepo),
    test: items.filter(item => item.repo === heldOutRepo),
  }));
}
