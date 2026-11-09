# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Released versions are appended by semantic-release from Conventional Commits.

## [Unreleased]

### Added

- Read-only MCP server for the myITprocess (Kaseya) public API (WYREAI-501), with stdio and stateless streamable HTTP (Conduit gateway) transports.
- Nine tools, one for each endpoint in the vendor's OpenAPI spec (`/public-api/v1`): clients, reviews, categories up for review, users, initiatives, findings, meetings, recommendations, and a recommendation's configurations. All are GET and `read` tier.
- Shared list parameters on every tool: `page` and `page_size` (always sent, default 1/100, capped at 100, never auto-paged), plus `filters` and `sort`. Filter predicates, operators and sort directions are validated against the spec's enums, and fields against each entity's documented non-array fields.
- Fixed upstream host `https://reporting.live.myitprocess.com`. There is no base-URL input. Every built URL is checked against that origin and the exact API path.
- Gateway mode (`AUTH_MODE=gateway`) takes the key only from `X-MyITprocess-Api-Key` and never reads the environment. The key is sent upstream as `MITP-API-KEY`.
- Security contract from the WYRE-AI fleet template: S2S HMAC verification that fails closed, `X-Conduit-Tool-Tiers` that can only narrow, refused redirects, a bounded upstream read (4 MiB), redaction of the key in tool output and logs, and structural truncation that keeps `page`, `pageSize` and `totalCount`.
- Vendor error mapping that keeps the HTTP status, the vendor message or validation fields, `Retry-After`, and any request or trace id. A 429 is reported, not retried, because the 50 requests/minute limit is shared by every integration that uses the MSP's key.
