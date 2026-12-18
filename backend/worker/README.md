# LegalViz MCP Worker

The public URL stays `https://api.legalviz.eu/mcp`. The Worker answers pings, initialisation, the initialised notification, tool listing, preflight and known unsupported probes. Tool calls, batches, unfamiliar messages and unrelated paths go to the existing origin. No database, environment variables, analytics token or Railway deployment are required.

## Prepare the file

From the repository root with Node 22.12+ and the backend dependencies present, run

```sh
node backend/worker/build.mjs
node --test backend/mcp/*.test.js
```

Use the entire generated **backend/worker/dist/worker.mjs** file in Cloudflare. The build obtains public metadata from the local MCP SDK and tool registrations without running any tools. The file is ignored by Git. Rebuild and redeploy alongside changes to tools, capabilities or protocol versions. Remove the routes before introducing authentication, sessions or new discovery endpoints. The Worker assumes a public, stateless server with the same catalogue for everyone.

## Set up the existing hostname

1. Add `legalviz.eu` to Cloudflare using [full DNS setup](https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/). Before changing nameservers, compare **all** records with the current DNS provider, including mail, TXT verification, subdomains and the website. Start with DNS-only records. Check DNSSEC and follow Cloudflare's migration instructions if enabled. At the registrar replace the current nameservers with the pair Cloudflare assigns. Wait for the zone to become active and for the edge certificate to cover `api.legalviz.eu`.
2. Keep the existing Railway custom domain and its verification records. Confirm the `api` CNAME matches Railway's dashboard (observed target `ql9kaycf.up.railway.app`). Follow [Railway's Cloudflare TLS instructions](https://docs.railway.com/networking/domains/working-with-domains). Use Full (strict) when the origin certificate covers the hostname. Railway documents Full for its fallback certificate. Never use Flexible. Enable the orange proxy for `api` only. Test the ordinary REST API before attaching the Worker.
3. In **Workers & Pages**, create a Hello World Worker named `legalviz-mcp`. Open **Edit code**, replace the entire script with the generated file, then deploy. Disable the public workers.dev URL and preview URLs. This script uses the DNS origin behind a [Worker Route](https://developers.cloudflare.com/workers/configuration/routing/routes/). A standalone workers.dev URL has no Railway origin.
4. Under **Settings → Domains & Routes → Add → Route**, select `legalviz.eu` and add `api.legalviz.eu/mcp*`. Choose fail open if offered so quota exhaustion falls back to Railway. Optionally add `api.legalviz.eu/.well-known/*` to absorb OAuth and OpenID discovery probes. Only the exact missing discovery paths listed in the handler receive local 404s. The wildcard includes query strings.
5. Cloudflare proxying affects **all** API paths, even outside the Worker routes. Check origin rate limits and unique-user estimates. Railway may see Cloudflare addresses. Do not blindly increase `TRUSTED_PROXY_HOPS` or trust client-supplied forwarding headers while the origin is directly reachable. Edge replies bypass the Railway limiter. Use Cloudflare rate limiting if necessary.

## Verify and roll back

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

To roll back, remove both Worker routes. To bypass Cloudflare entirely, return the API CNAME to DNS only after confirming Railway serves a valid certificate for the hostname.
