# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Released versions are appended by semantic-release from Conventional Commits.

## [Unreleased]

### Security

- Bump vite to 7.3.8 (via lockfile refresh) to fix CVE-2026-140097 / GHSA-p4f5-76q4-ffq7 in the dev server (WYREAI-2194).

### Added

- Read-only MCP server for the myITprocess (Kaseya) public API (WYREAI-501), with stdio and stateless streamable HTTP (Conduit gateway) transports.
- Nine tools, one for each endpoint in the vendor's OpenAPI spec (`/public-api/v1`): clients, reviews, categories up for review, users, initiatives, findings, meetings, recommendations, and a recommendation's configurations. All are GET and `read` tier.
- Shared list parameters on every tool: `page` and `page_size` (always sent, default 1/100, capped at 100, never auto-paged), plus `filters` and `sort`. Filter predicates, operators and sort directions are validated against the spec's enums, and fields against each entity's documented non-array fields.
- Fixed upstream host `https://reporting.live.myitprocess.com`. There is no base-URL input. Every built URL is checked against that origin and the exact API path.
- Gateway mode (`AUTH_MODE=gateway`) takes the key only from `X-MyITprocess-Api-Key` and never reads the environment. The key is sent upstream as `MITP-API-KEY`.
- Security contract from the WYRE-AI fleet template: S2S HMAC verification that fails closed, `X-Conduit-Tool-Tiers` that can only narrow, refused redirects, a bounded upstream read (4 MiB), redaction of the key in tool output and logs, and structural truncation that keeps `page`, `pageSize` and `totalCount`.
- Vendor error mapping that keeps the HTTP status, the vendor message or validation fields, `Retry-After`, and any request or trace id. A 429 is reported, not retried, because the 50 requests/minute limit is shared by every integration that uses the MSP's key.

### Fixed

- JWT redaction is now a linear single-pass scanner instead of a backtracking regex that was quadratic on vendor text such as `'-eyJ'` repeated (100k characters took about 3 s; 4M characters now take about 6 ms). JWTs glued to other text or to each other (no separator, or after a dotted `eyJ...` prefix) are now redacted in full instead of leaking their payload and signature.
- Structural truncation redacts each list item once instead of re-redacting the whole page on every binary-search step, also shrinks top-level arrays, and when the first item alone exceeds the cap returns it cut as clearly marked text (`truncated_item`) with the pagination fields, instead of an empty page.
- The HTTP transport answers a malformed request target (for example `//h:99999/`) with 400. It used to throw in the async request handler, an unhandled rejection that could take the process down.

### Changed

- Release images are now signed with cosign keyless signing (Sigstore, GitHub OIDC), by digest. The release workflow pin moves to `WYRE-AI/reusable-workflows@4c8ca03`, and the caller grants `actions: read` where it was missing. See "Verifying the image" in the README.

