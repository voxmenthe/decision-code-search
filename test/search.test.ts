import type { ChildProcess } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { getEventListeners, once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import type { Answer, JudgePort } from "../src/judge.ts";
import { presetDesign } from "../src/policy.ts";
import { formatTextOutput, skippedDocsWarning } from "../src/cli.ts";
import { MAX_FILE_BYTES } from "../src/corpus/walk.ts";
import { search, type SearchOptions } from "../src/search.ts";

function makeFixtureRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "dcs-search-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(
    path.join(dir, "src/stopper.py"),
    [
      '"""Clean shutdown on keyboard interrupt."""',
      "import signal",
      "",
      "class SignalStopper:",
      "    def __init__(self):",
      "        self.triggered = False",
      "",
      "    def install(self):",
      "        signal.signal(signal.SIGINT, self._handle)",
      "",
      "    def _handle(self, signum, frame):",
      "        self.triggered = True",
      "",
    ].join("\n"),
  );
  writeFileSync(
    path.join(dir, "src/engine.py"),
    [
      "from src.stopper import SignalStopper",
      "",
      "def run_engine():",
      "    stopper = SignalStopper()",
      "    stopper.install()",
      "    return stopper",
      "",
    ].join("\n"),
  );
  return dir;
}

function stubJudge(directForStopper: number): { judge: JudgePort; calls: number } {
  const tracker = { calls: 0 };
  const judge: JudgePort = async (req) => {
    tracker.calls++;
    const answers = new Map<string, Answer>();
    for (const q of req.questions) {
      if (q.kind === "yes") {
        const isTarget = req.state.units.some(
          (u) => q.instructions.includes(u.key) && u.text.includes("stopper.py"),
        );
        answers.set(q.id, { kind: "yes", p: isTarget ? 0.96 : 0.05 });
      } else if (q.kind === "score") {
        const isTarget = req.state.units.some(
          (u) => q.instructions.includes(u.key) && u.text.includes("stopper.py"),
        );
        answers.set(q.id, {
          kind: "score",
          mean: isTarget ? 2.9 : 0.4,
          p: isTarget
            ? [0.01, 0.02, 0.05, directForStopper]
            : [0.7, 0.2, 0.08, 0.02],
          confidence: 0.9,
        });
      } else {
        const keys = q.options.map((o) => o.key);
        const pick = keys.includes("implementation") ? "implementation" : keys[0]!;
        const p = Object.fromEntries(keys.map((k) => [k, k === pick ? 0.9 : 0.1 / Math.max(1, keys.length - 1)]));
        answers.set(q.id, { kind: "choice", key: pick, p, confidence: 0.9 });
      }
    }
    return {
      answers,
      receipts: [
        {
          requestHash: `stub-${tracker.calls}`,
          provider: "typesafe",
          endpoint: "stub://local",
          requestedModel: req.model,
          reportedModel: req.model,
          stage: req.stage,
          sampleId: req.sampleId ?? 0,
          cacheHit: false,
          bodyBytes: 1000,
          estimatedTokens: 350,
          upperBoundTokens: 700,
          questionCount: req.questions.length,
          usage: { inputTokens: 350, outputTokens: 0 },
          costUsd: (350 * 0.042) / 1_000_000,
          latencyMs: 12,
          longContext: false,
        },
      ],
    };
  };
  return {
    judge,
    get calls() {
      return tracker.calls;
    },
  };
}

function isolatedCache() {
  const cache = mkdtempSync(path.join(tmpdir(), "dcs-cache-"));
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(cache, { recursive: true, force: true });
  });
  vi.stubEnv("DCS_CACHE_DIR", cache);
  return cache;
}

function installSgrep(script: string) {
  const cache = isolatedCache();
  vi.stubEnv("PATH", cache + path.delimiter + process.env.PATH);
  const executable = path.join(cache, "sgrep");
  writeFileSync(executable, "#!/usr/bin/env node\n" + script, { mode: 0o755 });
  return executable;
}

function startParallelSearch(query: string, options: SearchOptions) {
  const children: ChildProcess[] = [];
  const spawned = (event: unknown) => children.push((event as { process: ChildProcess }).process);
  const events = channel("child_process");
  events.subscribe(spawned);
  const pending = search(query, options);
  events.unsubscribe(spawned);
  // loadIndex cannot have completed before search yields for the first time.
  const child = children.find((p) => p.spawnfile === "sgrep")!;
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  return { pending, child, closed };
}

it("localizes past the wide shortlist and cancels parallel sgrep on an answer hit", async () => {
  const root = makeFixtureRepo();
  const file = "src/stopper.py";
  writeFileSync(path.join(root, file),
    ["prepare", "finish"].map((name) => `def ${name}():\n${"    pass\n".repeat(5)}`).join(""));
  writeFileSync(path.join(root, "src/other.py"), "def alternate(): pass\n");
  const rows = [
    { path: file, start: 1, end: 1, content: "def prepare():" },
    { path: "src/other.py", start: 1, end: 1, content: "def alternate(): pass" },
    { path: file, start: 7, end: 7, content: "def finish():" },
  ].map((row, i) => ({ ...row, scores: { bm25: 0, semantic: 0.5, fused: (i + 1) / 4 } }));
  const executable = installSgrep(`console.log(JSON.stringify(${JSON.stringify(rows)}));`);
  const design = presetDesign("escalation-default");
  design.shortlist = { channel: "sgrep", k: 1 };
  design.route!.maxFiles = 1;
  design.escalation!.maxFiles = 1;
  design.escalation!.maxRegions = 1;
  design.verdict!.maxRegions = 1;
  const options = { root, design, judge: stubJudge(0.1).judge };
  const first = await search("engine", options);
  expect(first.escalated).toBe(true);
  expect(first.results).toMatchObject([
    { path: file, start: 7, end: 12, sources: ["sgrep"] },
    { path: "src/other.py", sources: ["sgrep"] },
  ]);

  writeFileSync(executable, "#!/usr/bin/env node\nsetTimeout(() => process.exit(2), 2000);");
  const { pending, child, closed } = startParallelSearch("engine", options);
  const cached = await pending;
  expect(child.killed).toBe(true);
  expect(cached.answerCacheHit).toBe(true);
  expect(cached.results).toEqual(first.results);
  expect(cached.requests).toBe(0);
  await closed;
});

it("forwards cancellation and stops even an sgrep child ignoring SIGTERM", async () => {
  installSgrep(`
    process.on("SIGTERM", () => {});
    console.log("ready");
    setTimeout(() => process.exit(2), 2000);
  `);
  const controller = new AbortController();
  const { pending, child, closed } = startParallelSearch("engine", {
    root: makeFixtureRepo(), signal: controller.signal, noCache: true,
  });
  await once(child.stdout!, "data");
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await closed;
  expect(child.signalCode).toBe("SIGKILL");
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
});

it("stops speculative sgrep when loading the index fails", async () => {
  installSgrep("setTimeout(() => process.exit(2), 2000);");
  const { pending, child, closed } = startParallelSearch("engine", {
    root: path.join(makeFixtureRepo(), "missing"),
  });
  await expect(pending).rejects.toMatchObject({ code: "ENOENT" });
  expect(child.killed).toBe(true);
  await closed;
});

it("runs lexical and smart walking-skeleton search, caches answers, invalidates on edit, and formats output", async () => {
  const repo = makeFixtureRepo();
  isolatedCache();

  const lex = await search("stop cleanly on keyboard interrupt", {
    root: repo,
    mode: "lexical",
  });
  expect(lex.requests).toBe(0);
  expect(lex.results[0]?.path).toBe("src/stopper.py");

  const design = {
    ...presetDesign("better-shortlist-jev"),
    shortlist: { channel: "lexical" as const, k: 16 },
  };
  const stub = stubJudge(0.92);
  const first = await search("stop cleanly on keyboard interrupt", {
    root: repo,
    mode: "smart",
    design,
    judge: stub.judge,
  });
  expect(first.answerCacheHit).toBe(false);
  expect(first.requests).toBeGreaterThan(0);
  expect(first.results[0]?.path).toBe("src/stopper.py");
  expect(first.usedBy?.refs[0]?.path).toBe("src/engine.py");
  expect(first.usedBy?.refs[0]?.text).toContain("SignalStopper");

  const text = formatTextOutput(first);
  expect(text).toContain("src/stopper.py:");
  expect(text).toContain("used by (SignalStopper):");
  expect(text).toContain("SignalStopper()");
  expect(text).toContain(" | "); // high-confidence top result prints body by default

  const callsBefore = stub.calls;
  const cached = await search("stop cleanly on keyboard interrupt", {
    root: repo,
    mode: "smart",
    design,
    judge: stub.judge,
  });
  expect(cached.answerCacheHit).toBe(true);
  expect(cached.requests).toBe(0);
  expect(cached.costUsd).toBe(0);
  expect(stub.calls).toBe(callsBefore);
  expect(cached.results.map((r) => `${r.path}:${r.start}-${r.end}`)).toEqual(
    first.results.map((r) => `${r.path}:${r.start}-${r.end}`),
  );

  // Editing an indexed file invalidates the answer cache via index fingerprint.
  writeFileSync(
    path.join(repo, "src/engine.py"),
    "from src.stopper import SignalStopper\n# updated\ndef run_engine():\n    return SignalStopper()\n",
  );
  const afterEdit = await search("stop cleanly on keyboard interrupt", {
    root: repo,
    mode: "smart",
    design,
    judge: stub.judge,
  });
  expect(afterEdit.answerCacheHit).toBe(false);
  expect(stub.calls).toBeGreaterThan(callsBefore);
});

it("mentions skipped docs only when the answer is not confident", async () => {
  const repo = makeFixtureRepo();
  isolatedCache();
  writeFileSync(path.join(repo, "GUIDE.md"), "# Guide\n");
  truncateSync(path.join(repo, "GUIDE.md"), 2 * MAX_FILE_BYTES);
  const design = {
    ...presetDesign("better-shortlist-jev"),
    shortlist: { channel: "lexical" as const, k: 16 },
  };
  const ask = (direct: number) =>
    search("stop cleanly on keyboard interrupt", {
      root: repo,
      mode: "smart",
      design,
      judge: stubJudge(direct).judge,
      fresh: true,
    });

  const confident = await ask(0.92);
  expect(confident.counts.skippedProse).toBe(1);
  expect(skippedDocsWarning(confident)).toBe("");

  const weak = await ask(0.4);
  expect(weak.absent).toBe(false);
  expect(skippedDocsWarning(weak)).toMatch(/^dcs: 1 Markdown\/reST file\(s\) exceeded size caps/);
});
