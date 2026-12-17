# bench module

Harness Bench headless mode. One question per process; the Runner supplies
`--baseurl`, `--key` and `prompt`; stdout carries one `<hb_result>` block.

## Architecture

| File | Responsibility |
| --- | --- |
| `args.ts` | Parse the six protocol arguments and build the endpoint URL. |
| `instructions.ts` | Generic, question-agnostic system prompt and force-answer prompt. |
| `task-plan.ts` | Runtime plans derived only from question shape (composite slogan / person / exact fact). Never answers. |
| `trace.ts` | Trace projection, attachment/key redaction and JSONL serialization. |
| `result.ts` | `<hb_result>` formatting and output-file collection. |
| `index.ts` | Orchestrator: clean previous task state, resolve model/adapter, image pre-analysis, answer guard, run, trace and result. |

## Research guard

`runBench` checks the session for at least one `websearch` / `deep_search` /
`webfetch` tool call. If none exists it re-runs the task with a forced retrieval
prompt; if still none exists it rejects the answer, writes no `<hb_result>` and
exits non-zero. Tests may disable this with `requireResearch: false`.

## No deep_search page fetching

The Runner's anticheat aborts a whole task when any target HTTPS fetch fails
certificate verification. Bench `deep_search` therefore returns search
content/snippets (`allowPageFetch: false`); explicit `webfetch` stays available
only for tasks that explicitly ask for a page-fetch tool (the Runner precheck
does); formal tasks run with page fetching disabled and use search content.

## No cross-run memory

Each bench process builds a fresh `Session` with no seed. The bench code never
reads `.sessions`, previous traces, or repository documents; previous traces in
the working directory are deleted before the task starts and are never kept as
history. The bench preset exposes only `websearch`, `deep_search`, `webfetch`
and `write_file`, so the agent has no local-file or shell bridge to any stored
Q&A.

## Hard rule

The system prompt must stay generic: no question answers, no benchmark entity
names, no per-question-type playbooks. Any question-shaped strategy belongs in
`task-plan.ts`, is generated from the prompt at runtime, and is prepended to the
task prompt — never baked into the system prompt. Snapshot tests lock the
generic system prompt and the generic task plans; optimization must not write
answer examples or per-question inducements back into either text.
