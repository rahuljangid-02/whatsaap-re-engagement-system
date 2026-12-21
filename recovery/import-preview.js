const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const env = require('node:util').parseEnv(fs.readFileSync('.env', 'utf8'))
if (
  env.COMPOSE_PROJECT_NAME !== 'matrix-next' ||
  env.SYNC_CMS !== 'false' ||
  env.LIVE_SEND !== 'false' ||
  !env.BRIDGE_KEY ||
  !env.OPERATOR_KEY
)
  throw Error('Preview only')
if (!env.PREVIEW_SECRET) {
  env.PREVIEW_SECRET = require('crypto').randomBytes(32).toString('hex')
  fs.appendFileSync('.env', '\nPREVIEW_SECRET=' + env.PREVIEW_SECRET + '\n')
}
const docker = (args, input) =>
  execFileSync('docker', ['compose', '-p', 'matrix-next', 'exec', '-T', 'n8n', ...args], {
    input,
    stdio: ['pipe', 'inherit', 'inherit'],
  })
function load(kind, items) {
  const path = '/tmp/' + crypto.randomUUID() + '.json'
  docker(['sh', '-c', 'umask 077; cat > ' + path], JSON.stringify(items))
  try {
    docker(['n8n', 'import:' + kind, '--input=' + path])
  } finally {
    docker(['node', '-e', 'require("fs").unlinkSync(' + JSON.stringify(path) + ')'])
  }
}
const workflows = ['12_matrix_inbound', '13_matrix_recovery', '14_matrix_approval'].map((f) =>
  require('../workflows/' + f + '.json'),
)
workflows[0].nodes[0].credentials.httpHeaderAuth = { id: 'MatrixPreview001', name: 'Preview incoming' }
const credential = (id, name, header, value) => ({
  id,
  name,
  type: 'httpHeaderAuth',
  data: { name: header, value },
})
load('credentials', [
  credential('MatrixPrivate001', 'Matrix internal', 'X-Matrix', env.BRIDGE_KEY),
  credential('MatrixManager001', 'Matrix operator', 'X-Operator', env.OPERATOR_KEY),
  credential('MatrixPreview001', 'Preview incoming', 'X-Kipps-Secret', env.PREVIEW_SECRET),
])
load('workflow', workflows)
// The isolated server already runs its own timer.
for (const w of [workflows[0], workflows[2]]) docker(['n8n', 'publish:workflow', '--id=' + w.id])
