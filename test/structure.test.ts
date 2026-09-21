import { expect, it } from "vitest";
import { indexFileText } from "../src/cards.ts";

it("recognizes qualified C++ methods rather than dropping their executable definitions", () => {
  const file = indexFileText(
    "allocator.cpp",
    "void Pool::free(Buffer buffer) {\n  recycle(buffer);\n}\n\nvoid Pool::release(Buffer buffer) {\n  delete_buffer(buffer);\n}\n",
    1,
    1,
  );
  expect(file.symbols.map((s) => [s.owner, s.name, s.line])).toEqual([
    ["Pool", "free", 1],
    ["Pool", "release", 5],
  ]);
});

it("locates decorated multiline async owners and nested workers without docstring definitions", () => {
  const text = `class Runner:
    @decorate(
        mode=True,
    )
    async def run(
        self, jobs,
    ):
        """Process jobs.
        def fake(): pass
        """
        async def worker(job):
            return await job.execute()
        return await gather(worker(job) for job in jobs)
`;
  const file = indexFileText("runner.py", text, 1, text.length);
  expect(file.symbols.map((s) => [s.name, s.owner, s.line, s.end])).toEqual([
    ["Runner", undefined, 1, 13],
    ["run", "Runner", 2, 13],
    ["worker", "Runner.run", 11, 12],
  ]);
});

it("spans a whole async definition whose body destructures a context manager", () => {
  const text = `async def fetch(url):
    """Read a response."""
    async with client(url) as (read, write):
        await read()

    return write
`;
  const file = indexFileText("fetch.py", text, 1, text.length);
  expect(file.symbols).toEqual([
    expect.objectContaining({
      name: "fetch",
      line: 1,
      end: 6,
      bodyStart: 1,
      kind: "function",
      doc: "Read a response.",
    }),
  ]);
});
