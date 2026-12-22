const assert = require('node:assert/strict')
const { build } = require('./engine')
const phone = '+12025550131'
const contact = {
  phone_number: phone,
  id: 'fixture',
  tags: [],
  custom_fields: { business_name: 'ABC Traders' },
}
const chat = {
  phone_number: phone,
  whatsapp_agent_uuid: 'fixture',
  manual_reply_enabled: false,
  messages: [],
}
let now = Date.parse('2026-12-19T05:00:00Z')
const env = {
  MODE: 'demo',
  QUIET_START: 20,
  QUIET_END: 9,
  TEST_PHONE: phone,
  AGENT_ID: 'fixture',
  AGENT_SCOPE: 'test',
  FIELD_KEY: 'name',
  STAGED_SALES: 'true',
  SYNC_CMS: 'true',
  LIVE_SEND: 'false',
  REMINDER_OWNER: 'n8n',
}
async function mock(url, method, data) {
  if (url.includes('conversation-by-number')) return { results: [structuredClone(chat)] }
  if (url.includes('templates/')) return []
  if (url.includes('custom-fields')) return Object.keys(require('./mapping.json')).map((name) => ({ name }))
  if (url.includes('?search=')) return { results: [structuredClone(contact)] }
  assert.ok(url.endsWith('/contacts/fixture/'), url)
  if (method === 'PATCH') {
    Object.assign(contact.custom_fields, data.custom_fields)
    contact.tags = data.tags
  }
  return structuredClone(contact)
}
const app = build(':memory:', process.env.MATRIX_FIXTURES || __dirname + '/../data', env, mock, () => now)
function add(role, content, delivery_status = 'sent') {
  now += 1000
  const msg = {
    id: String(now),
    role,
    content,
    created_at: new Date(now).toISOString(),
    delivery_status,
    reply_type: 'ai',
  }
  chat.messages.push(msg)
  return msg
}
async function turn(text) {
  const m = add('user', text)
  const result = await app.event({ phone, event_id: m.id, text, timestamp: m.created_at })
  assert.equal(result.cms, 'VERIFIED')
  return result
}
async function test() {
  add('user', '1000 kg TMT Steel')
  add('assistant', 'Stock check failed.')
  add('user', 'PVC Pipe')
  const history = await turn('What about my last order?')
  assert.match(history.message, /1000 Kg/)
  assert.match(history.message, /No confirmed order/)
  assert.deepEqual(history.choices, ['PVC Pipe', 'TMT Steel'])
  assert.equal((await turn('Yes')).question, 'SELECT_PRODUCT')
  const previous = await turn('TMT Steel')
  assert.equal(previous.phase, 'ESTIMATE')
  assert.equal(app.active(phone).qty, 1000)
  add('assistant','Would you like a written quote?','delivered')
  await turn('Yes')
  assert.ok(!contact.custom_fields.whatsapp_consent)
  const fresh=await turn('25 pieces PVC Pipe')
  assert.equal(fresh.permissionRequested,true)
  add('assistant',fresh.message,'delivered')
  const agreed=await turn('Yes')
  assert.equal(contact.custom_fields.whatsapp_consent,true)
  assert.equal(agreed.next,null)
  add('assistant',agreed.message,'delivered')
  await app.tick()
  assert.ok(app.active(phone).due>now)
  const review = await turn('quote cement 100 bags pickup')
  assert.equal(review.phase, 'REVIEW_PENDING')
  assert.match(review.message, /ABC Traders/)
  const quote = await turn('create quote')
  assert.equal(quote.phase, 'QUOTE_SAVED')
  assert.equal(contact.custom_fields.journey_phase, 'QUOTE_SAVED')
  add('assistant', quote.message, 'failed')
  await app.tick()
  assert.equal(app.active(phone).due, null)
  const retry = await turn('confirm order')
  assert.ok(!retry.order_id)
  add('assistant', retry.message, 'delivered')
  await app.tick()
  assert.equal(app.active(phone).phase, 'QUOTATION_SENT')
  const permission = await turn('Reminders yes')
  assert.equal(contact.custom_fields.whatsapp_consent, true)
  assert.equal(permission.next, null)
  add('assistant', permission.message)
  await app.tick()
  assert.ok(app.active(phone).due > now)
  const decline = await turn('No reminders')
  assert.equal(contact.custom_fields.whatsapp_consent, false)
  assert.equal(decline.next, null)
  assert.equal(decline.stage, 'QUOTATION_SENT')
  add('assistant', decline.message)
  await app.tick()
  assert.equal(app.active(phone).due, null)
  await turn('Call me in 2 minutes')
  const request = app.stats().callbacks[0]
  assert.equal(request.status, 'REVIEW_ONLY')
  await assert.rejects(app.callback(request), /unavailable/)
  const original = global.fetch
  let sent = 0
  global.fetch = async (url, opts) => {
    sent++
    assert.equal(url.href, 'https://example.kipps.ai/mock-campaign')
    assert.equal(opts.headers.Authorization, 'Api-Key test-only')
    assert.deepEqual(JSON.parse(opts.body), { phone })
    if (sent === 2) throw Error('timeout')
    return { ok: true }
  }
  try {
    Object.assign(env, {
      VOICE_ENABLED: 'true',
      VOICE_WEBHOOK: 'https://example.kipps.ai/mock-campaign',
      VOICE_API_KEY: 'test-only',
    })
    await assert.rejects(app.callback(request), /unavailable/)
    now += 120000
    assert.equal(app.stats().callbacks[0].status, 'DUE')
    assert.equal(sent, 0)
    chat.manual_reply_enabled = true
    await assert.rejects(app.callback(request), /needs review/)
    chat.manual_reply_enabled = false
    const outcomes = await Promise.allSettled([app.callback(request), app.callback(request)])
    assert.equal(outcomes[0].value.status, 'SUBMITTED')
    assert.equal(outcomes[1].status, 'rejected')
    assert.equal(sent, 1)
    await turn('Call me in 2 minutes')
    const second = app.stats().callbacks[0]
    now += 120000
    assert.equal((await app.callback(second)).status, 'CHECK_PROVIDER')
    await assert.rejects(app.callback(second), /unavailable/)
    assert.equal(sent, 2)
    await turn('Call me in 1 minute')
    const third = app.stats().callbacks[0]
    add('user', 'cancel callback')
    now += 60000
    await assert.rejects(app.callback(third), /needs review/)
    await turn('cancel callback')
    assert.equal(app.stats().callbacks.length, 0)
    assert.equal(sent, 2)
  } finally {
    global.fetch = original
    env.VOICE_ENABLED = 'false'
  }
  console.log(
    'PASS staff-approved voice callback, manual hold, cancellation, double-click, uncertain delivery',
  )
  const order = await turn('confirm order')
  assert.ok(order.order_id)
  assert.equal(contact.custom_fields.order_id, order.order_id)
  console.log(
    'PASS staged CRM readback, failed delivery, matching quote receipt, permission, timer and order',
  )
}
test().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
