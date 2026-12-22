const assert = require('node:assert/strict')
const fs = require('node:fs')
const env = require('node:util').parseEnv(fs.readFileSync('.env', 'utf8'))
if (
  env.COMPOSE_PROJECT_NAME !== 'matrix-next' ||
  env.SYNC_CMS !== 'false' ||
  env.LIVE_SEND !== 'false' ||
  !env.PREVIEW_SECRET
)
  throw Error('Local preview required')
const base = 'http://127.0.0.1:15778/webhook/matrix-inbound'
async function run() {
  const stats = await fetch('http://127.0.0.1:15680/stats', {
    method: 'POST',
    headers: { 'X-Operator': env.OPERATOR_KEY },
    body: '{}',
  })
  const status = await stats.json()
  assert.ok(status.simulator && !status.live && !status.sync)
  const phone = '+12025550139'
  const send = async (text, auth = true) => {
    const response = await fetch(base, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Kipps-Secret': auth ? env.PREVIEW_SECRET : 'invalid',
      },
      body: JSON.stringify({
        phone,
        text,
        timestamp: new Date().toISOString(),
        event_id: crypto.randomUUID(),
      }),
      signal: AbortSignal.timeout(50000),
    })
    if (!auth) {
      assert.ok([401, 403].includes(response.status), 'Unexpected unauthenticated status ' + response.status)
      return
    }
    assert.equal(response.status, 200)
    const result = await response.json()
    console.log(result.phase || result.stage, result.missing)
    return result
  }
  await send('hello', false)
  await send('cancel')
  await send('Cement quote')
  await send('10')
  await send('Okiee 30 order krdi')
  await send('business')
  const prompt = await send('delivery')
  assert.ok(prompt.missing.includes('destination_city'))
  assert.ok((await send('Proceed without it')).missing.includes('destination_city'))
  const review = await send('Company: Fixture Traders, City: Jaipur, Address: 42 Sample Road, PIN: 302001')
  assert.equal(review.phase, 'REVIEW_PENDING')
  const q = await send('Create quote')
  assert.equal(q.amount, 10500)
  assert.equal(q.phase, 'QUOTE_SAVED')
  assert.equal((await send('quote')).quotation_id, q.quotation_id)
  await send('cancel')
  console.log('PASS authenticated local n8n quotation and reference reuse')
  const materials = await send(JSON.stringify({materials:['P009','P002']}))
  assert.deepEqual(materials.missing,['quantity'])
  assert.ok(materials.otherItems.includes('TMT Steel'))
  const pvc=await send('25 pieces')
  assert.ok(pvc.choices.includes('Written quote'))
  const history=await send('My enquiries')
  assert.ok(history.choices.includes('PVC Pipe') && history.choices.includes('TMT Steel'))
  assert.equal((await send('Yes')).question,'SELECT_PRODUCT')
  assert.equal((await send('TMT Steel')).missing[0],'quantity')
  await send('cancel')
  assert.equal((await send('PVC Pipe')).enquiry_id,pvc.enquiry_id)
  await send('cancel')
  console.log('PASS authenticated form payload, history and named multi-item replies')
}
run().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
