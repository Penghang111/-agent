# bench module

Harness Bench headless mode. One question per process; the Runner supplies
`--baseurl`, `--key` and `prompt`; stdout carries one `<hb_result>` block.

## Architecture

| File | Responsibility |
| --- | --- |
| `args.ts` | Parse the six protocol arguments and build the endpoint URL. |
| `instructions.ts` | Minimal, question-agnostic system prompt and force-answer prompt. |
| `trace.ts` | Trace projection, attachment/key redaction and JSONL serialization. |
| `result.ts` | `<hb_result>` formatting and output-file collection. |
| `index.ts` | Orchestrator: clean previous task state, resolve model/adapter, image pre-analysis, answer guard, run, trace and result. |

## Research guard

`runBench` checks the session for at least one `websearch` / `deep_search` /
`webfetch` / `firecrawl` / `analyze_image` tool call. If none exists it re-runs the task with a
forced retrieval prompt; if still none exists it rejects the answer, writes no
`<hb_result>` and exits non-zero. Tests may disable this with
`requireResearch: false`.

## Page fetching and visual page content

Bench page reading goes through **Firecrawl** (`src/plugins/firecrawl`):
an explicit `firecrawl` tool exposes `action="search"` (full-page Markdown
results) and `action="scrape"` (complete Markdown + images/links/headings with
progressive `offset`/`maxChars`), while `webfetch` uses Firecrawl as its
primary page reader (falling back to Tavily `/extract` when Firecrawl
fails/is out of credits; bench no longer fetches target pages locally) and
`deep_search` refetches its Tavily hits through that Firecrawl `webfetch`
instead of stopping at search snippets. This keeps the agent from connecting
to arbitrary target hosts or image hosts locally through the Runner proxy
(whose target TLS verification aborts a task), and handles HTTP redirects and
some JS-rendered pages. `webfetch` is available to every task (4 calls for formal
tasks, 2 for the short precheck) and keeps the bounded call cap and host
blocklist. The host-wired `analyze_image` tool sends a page image URL to the
platform vision model first, and only on an empty URL result downloads the
image URL to the platform vision model (no local image download, avoiding
target-TLS aborts); results and failures are cached per image URL and vision
requests are bounded. Platform model streams are tracked by
`trackPlatformModelCalls` and submission requires at least one completed call,
so a task cannot be submitted with zero platform-model usage; local vision
timeouts are generous (60s pre-analysis, 70s per image, 140s total) and no new
vision call starts with less than 15s remaining, avoiding interrupted platform
requests that produce incomplete token usage. Failed bench tool calls return their error
as a normal tool result and refund budget/page slots, so one unavailable source
cannot trigger the core's consecutive-failure turn abort.

## No cross-run memory

Each bench process builds a fresh `Session` with no seed. The bench code never
reads `.sessions`, previous traces, or repository documents; previous traces in
the working directory are deleted before the task starts and are never kept as
history. The bench preset exposes only `websearch`, `deep_search`, `firecrawl`,
`webfetch`, `analyze_image` and `write_file`, so the agent has no local-file or shell bridge
to any stored Q&A. For post-run analysis only, setting
`DSH_BENCH_KEEP_TRACES=1` keeps the per-task traces of that run (default remains
delete-before-next-task); delete them after reading.

## Hard rule

The system prompt must stay minimal and question-agnostic: no question answers,
no benchmark entity names, no per-question-type playbooks, and no prompt-tuning
rules. Capabilities belong in code, tools and mechanical guards. A snapshot test
locks the minimal system prompt; future optimization must not write answer
examples, per-question inducements or tuning instructions back into prompts.
