# Changelog

## 0.7.1 — 2026-12-01

- Renders reuse the Typst compiler instead of creating one per PDF. Each new compiler kept about 4.5 MB of native memory for the life of the process, so a long-running server grew without bound (1,000 invoices: +4.4 GB, 16–18 ms each). Now one compiler per workspace and font set is kept (at most 8), its cache is trimmed after every render, and virtual files such as a cloud-safe logo are cleared before the next one. Same bytes out. 5,000 different one-page invoices through `renderPdfCloudSafe`: 34 → 299 MB, 0.33 ms each. Memory still grows by about 50 KB per render, so a server that renders hundreds of thousands of PDFs should still recycle its process now and then.

## 0.7.0 — 2026-11-29

- `compact: true` (CLI: `--compact`) on `renderPdf` and `renderPdfAsync`: lossless compaction into compressed object streams and a compressed xref stream (PDF 1.5). Every object keeps its number and its exact bytes; pages, text, links and accessibility tags are unchanged (checked with qpdf 12, poppler and pluma's own reader, pixel for pixel). The pluma example gets 27% smaller, a 400-row tagged table 84% (393 → 65 KB), a 7-page report 23% (102 → 78 KB) in under a millisecond. With `renderPdfAsync` it runs on the worker thread too. Input the compactor does not recognise (encryption, incremental updates, headers older than 1.5) is returned untouched. Off by default.

## 0.6.0 — 2026-11-29

- `@ararahq/pluma/render`: a light entry point with only the Markdown → PDF API (`renderPdf`, `renderPdfAsync`, `renderPdfCloudSafe`, themes, `markdownToTypstSource`). It skips the dataset/context engine (exceljs, apache-arrow, hyparquet, js-tiktoken) and the PDF reader that the main entry also loads: on 1 vCPU, import 230 → 23 ms and RSS +76 → +23 MB. The main entry exports exactly what it did. `package.json` gains `exports` (with `./*` so existing deep imports keep resolving) and `typesVersions` for TypeScript's `node10` resolution.
- `renderPdfCloudSafe` takes the page count from the Typst document instead of parsing the PDF it just produced.
- `renderPdfAsync(markdown, options)` compiles on a worker thread and returns a `Promise<Uint8Array>` with the same bytes as `renderPdf`, so a server keeps answering while a PDF is built. On 1 vCPU, a 7-page report: same 30 ms, longest event-loop stall p99 42 → 2.8 ms (p99.9 56 → 6 ms). One worker is reused, jobs run in order, the worker only holds the process open while a render is pending, and loads just the compiler. `closeRenderWorker()` stops it.

## 0.5.1 — 2026-11-29

- `renderPdf` takes `pdfTags: false` (CLI: `--no-tags`) to skip the accessibility structure tree. Tags stay on by default; without them a table-heavy report shrinks by about a quarter (a 7-page delivery report: 177 → 133 KB), which suits machine-generated documents sent by email.

## 0.5.0 — 2026-10-27

- `renderPdfCloudSafe` accepts a logo as bytes (`logo: { data, width? }`): PNG or JPEG up to 2 MiB and 4096 pixels per side, checked by their headers and mapped into an in-memory workspace, so hosted renders can carry a tenant's logo without reading anything from disk. `brand.logo` paths stay rejected.
- Titles, headings and table cells keep words whole instead of hyphenating ("Setem-bro", "Investi-mento"). A table too wide for its longest words shrinks its text down to 70%, and only past that hyphenates again rather than overflow into the next cell.
- Ship `brace-expansion` 1.1.21 and 2.1.7 in the locked dependency tree (GHSA-q2hr-2g5m-vwhr, GHSA-qhr7-859c-m2p7, GHSA-6j4f-fj2g-mc7p).

## 0.4.2 — 2026-08-25

- Preserve declared scalar types during Parquet export, including integer-looking `float64` and decimal values.
- Add isolated quick, standard, and giant benchmark suites with correctness assertions, fixed-token checks, database-style streams, round-trip exports, document I/O, and reproducible raw reports through 100 million rows.

## 0.4.1 — 2026-08-25

- Bundle the XLSX engine with a guarded compatibility patch for `uuid@11.1.1`, so consumers receive an audited dependency tree without requiring project-level overrides.

## 0.4.0 — 2026-08-25

- Added the versioned `.pluma` v2 context package with strict typed relations, checksums, provenance, LLM-readable views, and v1 reader compatibility.
- Added bounded iterable, async iterable, Node stream, CSV, XLSX, and Parquet compilation and streaming CSV/XLSX/Parquet exports.
- Added ordered block indexes, predicate pruning, materialized exact aggregates, `explain`, evidence, `queryStream`, and `exportQuery`.
- Added token and resource budgets, spillable aggregate construction, typed CSV/XLSX round trips, and spreadsheet-injection protection.
- Added matching CLI and MCP surfaces plus reproducible 1M/10M benchmark reports and a configurable 100M harness.

## 0.3.0 — 2026-08-25

- Added the open `.pluma` package, bounded CSV/XLSX/Parquet compiler, integrity verification, exact structured queries, block provenance, and exact tokenizer budgets.
- Added streaming CSV/XLSX/Parquet exports, local CLI commands, and synchronous plus durable MCP context tools.
- Added managed direct uploads, durable compile/export jobs, isolated context workers, encrypted account-scoped storage, and the Context workbench.
- Kept the Markdown-to-PDF engine, readers, and local runtime under MIT.

## 0.2.0 — 2026-08-24

- Strengthened the Markdown-to-PDF engine, CLI, branding contract, hosted-safe
  renderer, and machine-readable output for customer-facing document workflows.
- Added PDF, HTML, and public-URL to Markdown APIs with structured metadata,
  warnings, strict resource budgets, and SSRF-safe URL fetching.
- Added read/render commands to the CLI and a safe-by-default MCP server.
- Added `renderPdfCloudSafe` for untrusted hosted workloads.
- Added the Pluma Cloud application: REST API, typed TypeScript SDK, Better Auth,
  Postgres quotas/idempotency, Stripe billing, dashboard, docs, and anonymous
  playground.
- Added isolated Linux workers, Docker/Compose packaging, migration and Stripe
  reconciliation commands, readiness checks, retention cleanup, third-party
  notices, and release validation across all workspaces.

## 0.1.1

- Published the original local Markdown-to-PDF library and CLI.
