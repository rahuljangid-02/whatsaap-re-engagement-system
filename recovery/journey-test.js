const assert = require('node:assert/strict')
const { build } = require('./engine')
let now = Date.parse('2026-12-19T18:30:00Z')
const app = build(
  ':memory:',
  process.env.MATRIX_FIXTURES || __dirname + '/../data',
  { STAGED_SALES: 'true', MODE: 'demo', QUIET_START: 24, QUIET_END: 0 },
  () => {
    throw Error('external')
  },
  () => now,
)
const phone = '+12025550130'
async function send(text, details) {
  now += 1000
  const r = await app.event({
    phone,
    text,
    details,
    timestamp: new Date(now).toISOString(),
    event_id: String(now),
  })
  console.log(text, r.phase, r.missing, r.message?.slice(0, 34))
  return r
}
async function test() {
  const before = app.stock('P001')
  assert.equal((await send('Cement quote')).missing[0], 'quantity')
  assert.equal((await send('10')).missing[0],'quantity')
  assert.equal((await send('Okiee 30 order krdi')).missing[0],'billing_type')
  assert.equal(app.active(phone).qty,30)
  assert.equal((await send('100 bags')).missing[0], 'billing_type')
  assert.equal((await send('business')).missing[0], 'fulfilment')
  assert.equal((await send('delivery')).missing[0], 'business_name')
  assert.equal((await send('Proceed without it')).missing[0], 'business_name')
  assert.equal(
    (await send('Company: ABC Traders, City: Jaipur, Address: 42 Industrial Area')).missing[0],
    'pincode',
  )
  assert.equal((await send('302001')).phase, 'REVIEW_PENDING')
  assert.equal((await send('Confirm Order')).order_id, undefined)
  assert.equal((await send('120 bags')).phase, 'REVIEW_PENDING')
  assert.equal((await send('1')).quotation_id,undefined)
  const q = await send('Create quote')
  assert.equal(q.amount, 42000)
  assert.match(q.message, /ABC Traders/)
  assert.equal((await send('quote')).quotation_id, q.quotation_id)
  assert.equal(q.next, null)
  assert.ok((await send('Reminders yes')).next)
  now += 121000
  assert.match(JSON.stringify(await app.tick()), /Matrix follow-up/)
  assert.equal(app.stock('P001'), before)
  now += 121000
  assert.match(JSON.stringify(await app.tick()), /reminder later/)
  now += 121000
  assert.equal((await app.tick()).processed, 0)
  assert.ok((await send('Confirm Order')).order_id)
  await send('Confirm Order')
  assert.equal(app.stock('P001'), before - 120)
  assert.match(app.document({ id: q.quotation_id }).document, /42 Industrial Area/)
  await send('quote 100 bags cement')
  await send('pickup')
  await send('GST billing')
  assert.equal((await send('bad')).missing[0], 'gstin')
  assert.equal((await send('skip gst')).phase, 'REVIEW_PENDING')
  await send('Create quote')
  assert.equal((await send('10% discount')).phase, 'NEGOTIATING')
  assert.equal((await send('accept')).phase, 'REVIEW_PENDING')
  assert.equal((await send('create quote')).amount, 33250)
  assert.equal((await send('change quantity')).missing[0], 'quantity')
  assert.equal((await send('50 bags')).phase, 'REVIEW_PENDING')
  assert.equal((await send('Create quote')).amount, 17500)
  const combined = await send(
    'Quote 100 bags cement delivery, Company: ABC Traders, City: Jaipur, Address: 52 Main Road, PIN: 302001',
  )
  assert.equal(combined.phase, 'REVIEW_PENDING')
  assert.match(combined.message, /52 Main Road, Jaipur, 302001/)
  assert.match(combined.message, /35,000/)
  assert.equal((await send('PIN: 123')).missing[0], 'pincode')
  assert.equal((await send('create quote')).quotation_id, undefined)
  assert.equal((await send('302002')).phase, 'REVIEW_PENDING')
  assert.equal((await send('Create quote')).amount, 35000)
  assert.equal((await send('STOP')).status, 'OPT_OUT')
  assert.equal((await send('quote')).status, 'OPT_OUT')
}
test().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
