# myITprocess MCP Server

A read-only [Model Context Protocol](https://modelcontextprotocol.io) server for the [myITprocess](https://help.myitprocess.kaseya.com/help/Content/setup-admin/myitprocess-api.html) (Kaseya) public API. It gives an MSP's vCIO and account teams client roadmap data for QBR prep: clients, alignment reviews, findings, recommendations, initiatives and meetings.

The myITprocess public API is GET only. This server exposes exactly the 9 endpoints in the vendor's OpenAPI spec (`https://reporting.live.myitprocess.com/docs/v1.yaml`), one tool each. There is no raw-request tool.

## Tools

| Tool | Endpoint |
| --- | --- |
| `myitprocess_clients_list` | `GET /public-api/v1/clients` (active and inactive) |
| `myitprocess_reviews_list` | `GET /public-api/v1/reviews` (active reviews) |
| `myitprocess_reviews_overdue_categories_list` | `GET /public-api/v1/reviews/categories/overdue` |
| `myitprocess_users_list` | `GET /public-api/v1/users` (active users) |
| `myitprocess_initiatives_list` | `GET /public-api/v1/initiatives` |
| `myitprocess_findings_list` | `GET /public-api/v1/findings` |
| `myitprocess_meetings_list` | `GET /public-api/v1/meetings` |
| `myitprocess_recommendations_list` | `GET /public-api/v1/recommendations` |
| `myitprocess_recommendations_configurations_list` | `GET /public-api/v1/recommendations/{recommendation_id}/configurations` |

Every tool takes the same list parameters:

- `page` (default 1) and `page_size` (default 100, capped at 100). Each call returns one page as `{page, pageSize, totalCount, items}`, and the server never pages automatically. Both values are always sent, because the spec says an empty pagination rule returns every result.
- `filters`: up to 10 entries of `{field, predicate, condition, operator?}`. `predicate` is one of `equal`, `notEqual`, `greaterThan`, `lessThan`, `contains`. `operator` is `and` or `or`. `field` must be one of the documented non-array fields of that endpoint's entity, for example `status` or `client.name`.
- `sort`: up to 5 entries of `{field, direction?}`. `direction` is `asc` (the default) or `desc`.

`recommendation_id` must be a positive integer.

### Query encoding (to confirm with a live key)

The spec declares `paginationRule`, `queryFilters` and `sortingRules` as query objects and arrays, but it does not say how they are serialized. This server sends them the way Swagger UI does for form-style parameters:

```
?page=1&pageSize=100
 &queryFilters={"field":"status","predicate":"equal","condition":"Accepted"}
 &sortingRules={"field":"name","direction":"asc"}
```

Each filter and each sort rule is its own repeated parameter. The encoding lives in one function (`listQuery` in `src/tools/endpoint.ts`), so it can be changed in one place if a live test shows otherwise.

## Authentication

Create an API key in myITprocess under **My Account > Account Settings > API Keys > Add API key**. Copy it right away, because it is masked afterwards. The key belongs to one IT provider (MSP) account and can read every client that account manages. Revoke it on the same page.

The server sends the key upstream in the `MITP-API-KEY` header.

- **stdio / `AUTH_MODE=env`**: set `MYITPROCESS_API_KEY`.
- **`AUTH_MODE=gateway`** (the container default): the key comes only from the `X-MyITprocess-Api-Key` request header. The environment is never read. A request without the header gets a 401.

## Rate limit

myITprocess allows **50 requests per minute per IT provider**. Every integration that uses the MSP's keys shares that budget. The server makes one upstream request per tool call. It does not retry, and a 429 is returned to the caller with any `Retry-After` value.

## Tool tiers

Every tool is `read`, and `MYITPROCESS_TOOL_TIERS` defaults to `read`. In HTTP mode, Conduit can send `X-Conduit-Tool-Tiers` to narrow the set for one request. A header that is present but empty, or that names no configured tier, exposes zero tools.

## Configuration

See [`.env.example`](.env.example). Main variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `MYITPROCESS_API_KEY` | (none) | API key for stdio and `AUTH_MODE=env` |
| `AUTH_MODE` | `env` (`gateway` in the image) | Credential source |
| `MYITPROCESS_TOOL_TIERS` | `read` | Enabled tiers |
| `MCP_TRANSPORT` | `stdio` (`http` in the image) | Transport |
| `CONDUIT_S2S_SECRET` | (none) | Required for HTTP. At least 32 characters and not a placeholder |
| `MYITPROCESS_REQUEST_TIMEOUT_MS` | `30000` | Upstream timeout |
| `MYITPROCESS_MAX_RESPONSE_CHARS` | `60000` | Tool output cap |
| `MYITPROCESS_MAX_UPSTREAM_BYTES` | `4194304` | Upstream body cap |

The upstream host is fixed at `https://reporting.live.myitprocess.com`. There is no base-URL setting or header.

## Running

### stdio

```bash
npm ci --ignore-scripts && npm run build
MYITPROCESS_API_KEY=... node dist/index.js
```

### HTTP behind the Conduit gateway

```bash
docker build -t myitprocess-mcp .
docker run -p 127.0.0.1:8080:8080 -e CONDUIT_S2S_SECRET="$(openssl rand -hex 32)" myitprocess-mcp
```

`POST /mcp` requires a valid `X-Gateway-S2S` header and `X-MyITprocess-Api-Key`. `GET /health` is unauthenticated and reads no credentials.

## Security

- GET only, with 9 fixed paths. Every built URL is checked against the fixed origin and the exact path. Redirects are refused.
- `recommendation_id` is validated as a positive integer and then percent-encoded. Separators, dot segments and encoded separators are rejected.
- Upstream bodies are capped at 4 MiB while streaming. Tool output is redacted (the key in use, `MITP-API-KEY` echoes, bearer tokens, JWTs) before it is truncated.
- Logs go to stderr and are redacted, including the per-request gateway key.
- The HTTP server refuses to start without a strong `CONDUIT_S2S_SECRET`, unless `MCP_ALLOW_INSECURE_DEV=1`, which binds to loopback only.
- Data sensitivity: findings and recommendations can describe security gaps at the MSP's clients, and users include staff names. Store one key per Conduit org and never share it across orgs.

## Development

```bash
npm ci --ignore-scripts
npm run build
npm test
npm run lint
npm run lint:destructive
npm run typecheck
npm run smoke
```

Tests mock `fetch` and make no network calls.

## Verifying the image

Release images on `ghcr.io/wyre-ai/myitprocess-mcp` are signed with
[cosign](https://docs.sigstore.dev/cosign/overview/) keyless signing (Sigstore,
GitHub OIDC) by the shared
[release workflow](https://github.com/WYRE-AI/reusable-workflows#verifying-the-image).
Releases published before signing was turned on are not signed.

**cosign v3 or later is required.** Images are signed with cosign v3, which uses
the new Sigstore bundle format; cosign v2 does not find the signature.

Resolve the tag to a digest, then verify the digest:

```bash
IMAGE=ghcr.io/wyre-ai/myitprocess-mcp
DIGEST=$(docker buildx imagetools inspect "$IMAGE:latest" --format '{{json .Manifest.Digest}}' | tr -d '"')

cosign verify "$IMAGE@$DIGEST" \
  --certificate-identity-regexp '^https://github\.com/WYRE-AI/reusable-workflows/\.github/workflows/mcp-server-release\.yml@.+$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-github-workflow-repository WYRE-AI/myitprocess-mcp \
  --certificate-github-workflow-ref refs/heads/main \
  --certificate-github-workflow-trigger push
```

Deploy by the `@sha256:...` digest, not a tag. Each release's workflow summary
prints the digest and this command with the values filled in.

## License

Apache-2.0
