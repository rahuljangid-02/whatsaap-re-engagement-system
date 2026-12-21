// Generate an isolated, loopback-only Compose project without copying operational settings.
const fs = require('node:fs')
const key = () => require('node:crypto').randomBytes(32).toString('hex')
if (!fs.existsSync('.env')) {
  const template = fs.readFileSync('.env.example', 'utf8')
  fs.writeFileSync(
    '.env',
    template.replace(/^((?:BRIDGE|OPERATOR)_KEY)=$/gm, '$1=' + 'GENERATE').replaceAll('GENERATE', key) +
      '\nCOMPOSE_PROJECT_NAME=matrix-next\nEDITOR_PORT=15778\nDASH_PORT=15680\nGATE_PORT=15681\n',
    { flag: 'wx', mode: 0o600 },
  )
}
const env = require('node:util').parseEnv(fs.readFileSync('.env', 'utf8'))
for (const [k, v] of Object.entries({
  COMPOSE_PROJECT_NAME: 'matrix-next',
  LIVE_SEND: 'false',
  SYNC_CMS: 'false',
  AGENT_SCOPE: 'test',
  EDITOR_PORT: '15778',
  DASH_PORT: '15680',
  GATE_PORT: '15681',
}))
  if (env[k] !== v) throw Error('Unsafe preview setting: ' + k)
if (!env.BRIDGE_KEY || !env.OPERATOR_KEY || env.BRIDGE_KEY === env.OPERATOR_KEY)
  throw Error('Check local keys')
for (const p of ['.recovery', 'data/matrix-quotes', 'n8n_data']) fs.mkdirSync(p, { recursive: true })
console.log('Isolated preview configuration verified')
