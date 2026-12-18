import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export async function deploy(source, env, send = fetch) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_WORKER_NAME: name } = env
  if (!token || !/^[a-f0-9]{32}$/i.test(account || '') || !/^[a-z0-9_][a-z0-9_-]*$/.test(name || '')) {
    throw new Error('Check CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_WORKER_NAME and CLOUDFLARE_API_TOKEN')
  }
  async function api(path, body) {
    const response = await send(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/${path}`, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    })
    const data = await response.json()
    if (!response.ok || !data.success || !data.result) {
      throw new Error(`Cloudflare ${path} HTTP ${response.status}, codes ${data.errors?.map(e => e.code).join(', ')}`)
    }
    return data.result
  }

  const deployments = `scripts/${name}/deployments`
  const versions = `workers/${name}/versions`
  const latest = async () => (await api(deployments)).deployments[0]
  const current = await latest()
  if (current?.versions?.length !== 1 || current.versions[0].percentage !== 100) {
    throw new Error('Expected an existing Worker with one active version. Check for a gradual rollout.')
  }
  const active = await api(`${versions}/${current.versions[0].version_id}`)
  if (active.bindings?.length || active.assets) throw new Error('Expected a standalone Worker without bindings or assets')
  const compatibility = { compatibility_date: active.compatibility_date, compatibility_flags: active.compatibility_flags }
  const tag = createHash('sha256').update(source).digest('hex')
  if (active.annotations?.['workers/tag'] === tag) return 'Worker already up to date'

  const version = await api(versions, {
    ...compatibility,
    annotations: { 'workers/tag': tag, 'workers/message': `LegalViz MCP ${env.GITHUB_SHA}` },
    main_module: 'worker.mjs',
    modules: [{ name: 'worker.mjs', content_type: 'application/javascript+module', content_base64: source.toString('base64') }],
  })
  if (!version.id || (await latest()).id !== current.id) throw new Error('Missing version or concurrent deployment')
  await api(deployments, { strategy: 'percentage', versions: [{ version_id: version.id, percentage: 100 }] })
  return `Deployed ${name} version ${version.id}`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await deploy(await readFile(new URL('./dist/worker.mjs', import.meta.url)), process.env))
}
