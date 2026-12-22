# LegalViz MCP Worker

The public URL stays `https://api.legalviz.eu/mcp`. The Worker serves MCP 2026-07-28 `server/discover` and `tools/list` as JSON. It also handles the legacy SSE handshake and catalogue, pings, the initialised notification, preflight and known unsupported probes. Tool calls, batches, unfamiliar messages and unrelated paths go to the existing origin. No database, environment variables, analytics token or Railway deployment are required.

The tool catalogue is static. Both protocols advertise `tools.listChanged: false`. For clients that still send `subscriptions/listen`, the Worker acknowledges an empty set of notifications and immediately completes the stream. If the server gains live notifications, update the Worker before advertising them.

Legacy pings receive an empty success result. For MCP 2026-07-28 the Worker returns the SDK's HTTP 404 with JSON-RPC error `-32601` for `ping`. The build takes this response from the SDK and the API homepage from [the shared JSON document](../routes/api-homepage.json).

## Automatic updates from GitHub Actions

After the first dashboard deployment, configure [repository Actions settings](https://github.com/maastrichtlawtech/legalviz.eu/settings/secrets/actions). Use a dedicated Cloudflare API token scoped to the existing Worker where possible, with permission to read and deploy Worker versions (Workers Scripts Edit for the relevant account). No DNS or route permissions are needed.

| GitHub setting | Name | Value |
|---|---|---|
| Repository secret | `CLOUDFLARE_API_TOKEN` | Cloudflare API token |
| Repository variable | `CLOUDFLARE_WORKER_NAME` | Optional if the Worker is named `legalviz-mcp` |
| Repository variable | `CLOUDFLARE_ACCOUNT_ID` | 32-character account ID. Set this last to enable deployment |

The [Pages workflow](../../.github/workflows/pages.yml) reuses the tested backend dependencies on main. A separate job downloads the generated module and compares its SHA-256 hash with the active version's tag. The first run publishes a tagged version. Subsequent runs upload only changed bundles. The job preserves the compatibility date and flags and leaves DNS, routes and logging settings in Cloudflare. Use a dedicated Worker without bindings, assets or gradual rollouts. The workflow checks live discovery and both tool lists without passing the Cloudflare token to the verification step.

To run immediately, select **Actions → Deploy Vite to GitHub Pages → Run workflow → main**. This also runs the website deployment. A failed verification does not roll back a published version. Check DNS and the Worker route first. To pause automation, remove the account ID variable before rolling back via Cloudflare's deployment history. Otherwise the next successful main build can republish the current code.

## Prepare the file manually

From the repository root with Node 22.12+ and the backend dependencies present, run

```sh
node backend/worker/build.mjs
node --test backend/mcp/*.test.js
```

Use the entire generated **backend/worker/dist/worker.mjs** file in Cloudflare. The build obtains public metadata from the local MCP SDK and tool registrations without running any tools. The file is ignored by Git. If automation is disabled, rebuild and redeploy alongside changes to tools, capabilities or protocol versions. Remove the routes before introducing authentication, sessions or new discovery endpoints. The Worker assumes a public, stateless server with the same catalogue for everyone.

## Set up the existing hostname

1. Add `legalviz.eu` to Cloudflare using [full DNS setup](https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/). Before changing nameservers, compare **all** records with the current DNS provider, including mail, TXT verification, subdomains and the website. Start with DNS-only records. Check DNSSEC and follow Cloudflare's migration instructions if enabled. At the registrar replace the current nameservers with the pair Cloudflare assigns. Wait for the zone to become active and for the edge certificate to cover `api.legalviz.eu`.
2. Keep the existing Railway custom domain and its verification records. Confirm the `api` CNAME matches Railway's dashboard (observed target `ql9kaycf.up.railway.app`). Follow [Railway's Cloudflare TLS instructions](https://docs.railway.com/networking/domains/working-with-domains). Use Full (strict) when the origin certificate covers the hostname. Railway documents Full for its fallback certificate. Never use Flexible. Enable the orange proxy for `api` only. Test the ordinary REST API before attaching the Worker.
3. In **Workers & Pages**, create a Hello World Worker named `legalviz-mcp`. Open **Edit code**, replace the entire script with the generated file, then deploy. Disable the public workers.dev URL and preview URLs. This script uses the DNS origin behind a [Worker Route](https://developers.cloudflare.com/workers/configuration/routing/routes/). A standalone workers.dev URL has no Railway origin.
4. Under **Settings → Domains & Routes → Add → Route**, select `legalviz.eu` and add `api.legalviz.eu/mcp*`. Choose fail open if offered so quota exhaustion falls back to Railway. Add `api.legalviz.eu/.well-known/*` to handle OAuth, OpenID and Mistral's `/.well-known/mcp/server-card/mcp` probes. Only the exact missing discovery paths listed in the handler receive local 404s. The wildcard includes query strings.
5. Add the exact route `api.legalviz.eu/robots.txt` to the same Worker. It serves `Disallow: /` for all crawlers on the API hostname. The main website keeps its own crawl policy and sitemap. This is voluntary guidance for crawlers and leaves API and MCP access open.
6. Add `api.legalviz.eu/api/*` to the same Worker before running deployment verification. Only `OPTIONS` requests receive a local 204. All other REST requests pass straight through to Railway without caching. Keep the preflight headers in sync with `cors()` in `backend/server.js`. Remove this route to roll back REST handling alone.
7. Add the exact route `api.legalviz.eu/` for the API documentation. The Worker serves GET, HEAD and OPTIONS there. The main website and `/health` remain outside this route.
8. Add `api.legalviz.eu/openapi.json*`, `api.legalviz.eu/swagger.json*` and `api.legalviz.eu/manifest.json*` to cover probes with query strings. The Worker checks the exact pathname and returns 404 for GET and HEAD and 204 for OPTIONS. Remove the corresponding route, handler entry and verification check before publishing any of these documents.
9. Cloudflare proxying affects **all** API paths, even outside the Worker routes. Check origin rate limits and unique-user estimates. Railway may see Cloudflare addresses. Do not blindly increase `TRUSTED_PROXY_HOPS` or trust client-supplied forwarding headers while the origin is directly reachable. Edge replies bypass the Railway limiter. Use Cloudflare rate limiting if necessary.

## Verify and roll back

Run `node backend/worker/verify.mjs` after building to compare live discovery and both catalogues with the local bundle. Roll out the backend before advertising a new protocol at the edge so the origin can execute its tool calls.

```sh
curl -i https://api.legalviz.eu/mcp \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Content-Type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"ping"}'

curl -i https://api.legalviz.eu/mcp \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Content-Type: application/json' \
  --data '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_eu_law","arguments":{"query":"GDPR","limit":1}}}'
```

The ping should return HTTP 200, `X-LegalViz-MCP: edge` and an SSE message with an empty result and ID 1. It should leave no Railway log entry. The second request deliberately wakes Railway. Check the search result and the Railway tool log. It should have no edge marker. Test a real client connection as well.

Enable Workers Logs if desired and filter for `mcpEdge`. The handler emits only fixed categories and status codes. Platform invocation logs can include additional request metadata. Compare Railway request gaps and resource usage over a full day. Other API traffic and outbound activity can still prevent sleep.

To roll back the crawler policy alone, remove the `api.legalviz.eu/robots.txt` route. To roll back the entire Worker, remove all its routes. To bypass Cloudflare entirely, return the API CNAME to DNS only after confirming Railway serves a valid certificate for the hostname.
