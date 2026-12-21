const assert = require('node:assert/strict')
const { draft } = require('./dialog')
const { connect } = require('./kipps')

async function routing() {
  const quote = { reason: 'QUOTE', lang: 0, count: 0, quote: { total: 3500000 } }
  const refill = { reason: 'REPEAT', lang: 0, count: 0, product: 'Cement' }
  const config = { name: 'quote_fixture', approved: true, variables: { context: 'message' } }
  const env = { TEMPLATES: JSON.stringify({ REMIND_0_1: config }) }
  let rows = [{ name: config.name, status: 'APPROVED' }]
  const adapter = connect(async (url) => {
    assert.ok(url.includes('/templates/'))
    return rows
  }, env)
  assert.equal(await adapter.ready(quote, draft(quote)), true)
  assert.equal(draft(refill).strategy, 'REPLENISH')
  assert.equal(adapter.configured(refill, draft(refill)), false)
  assert.equal(await adapter.ready(refill, draft(refill)), false)
  env.TEMPLATES = JSON.stringify({ REMIND_0_1: config, REPLENISH_0_1: { ...config, name: 'refill_fixture' } })
  assert.equal(await adapter.ready(refill, draft(refill)), false)
  rows.push({ name: 'refill_fixture', status: 'APPROVED' })
  assert.equal(await adapter.ready(refill, draft(refill)), true)
  for (const status of ['PENDING', undefined]) {
    rows = [{ name: config.name, status }]
    assert.equal(await adapter.ready(quote, draft(quote)), false)
  }
  console.log('PASS quote-only mapping excludes refill and pending/missing status blocks quote')
}

function salesContract() {
  const sales = require('../sales/sales')
  const legacy = require('../workflows/11_matrix_sales.json')
  const inbound = require('../workflows/12_matrix_inbound.json')
  const node = (name) => legacy.nodes.find((n) => n.name === name).parameters
  for (const [hook, path] of [[node('Webhook'), 'sales'], [inbound.nodes[0].parameters, 'matrix-inbound']]) {
    assert.equal(hook.httpMethod, 'POST')
    assert.equal(hook.path, path)
    assert.equal(hook.authentication, 'headerAuth')
  }
  assert.equal(inbound.nodes[1].parameters.jsonBody, '={{ $json.body }}')
  assert.equal(inbound.nodes[1].parameters.url, 'http://recovery:5680/event')
  const embedded = node('Calculate').jsCode.split('const result=sales(')[0].trim()
  assert.equal(embedded.replace(/\r\n/g, '\n'), sales.toString().replace(/\r\n/g, '\n'))
  assert.equal(node('Save needed').conditions.conditions[0].rightValue, 'GENERATED')
  const body = { product: 'Cement', quantity: 100 }
  const calculate = (billing) => sales({ ...body, billing },
    [{ product_id: 'P001', product_name: 'Cement', unit: 'Bag', unit_price: 350, min_order_qty: 20 }],
    [{ product_id: 'P001', available_stock: 400 }], 'fixture', new Date('2026-12-19T05:00:00Z'))
  assert.equal(calculate().status, 'ESTIMATE')
  assert.equal(calculate('preview').total_amount, 35000)
  assert.equal(calculate('QUOTE|Test Shop|SKIP|Jaipur|34000').status, 'PRICE_CHANGED')
  assert.equal(calculate('QUOTE|Test Shop|SKIP|Jaipur|35000').status, 'GENERATED')
  console.log('PASS local exports + sales calculator: estimate, stale price, generated quote (no file write)')
  return body
}

async function boundary() {
  const body = salesContract()
  const phone = '+12025550187'
  const now = Date.parse('2026-12-19T05:30:00Z')
  const message = { role: 'user', id: 'fixture', created_at: new Date(now).toISOString(), content: '100 cement' }
  const chat = { phone_number: phone, whatsapp_agent_uuid: 'test', manual_reply_enabled: false, messages: [message] }
  const contact = { phone_number: phone, id: 'c', tags: [], custom_fields: { whatsapp_consent: true } }
  let calls = 0
  const mock = async (url, method, data) => {
    calls++
    if (url.includes('conversation-by-number')) return { results: [chat] }
    if (url.includes('custom-fields')) return Object.keys(require('./kipps').fields({})).map(name => ({ name }))
    if (url.includes('?search=')) return { results: [contact] }
    if (!url.endsWith('/contacts/c/')) throw Error('unexpected request')
    if (method === 'PATCH') Object.assign(contact, data)
    return structuredClone(contact)
  }
  const env = { SYNC_CMS: 'true', FIELD_KEY: 'name', TEST_PHONE: phone, AGENT_ID: 'test',
    MODE: 'demo', LIVE_SEND: 'false', REMINDER_OWNER: 'kipps' }
  const app = require('./engine').build(':memory:', process.env.MATRIX_FIXTURES, env, mock, () => now)
  await assert.rejects(app.event(body), /identity/)
  await assert.rejects(app.event({ text: message.content }), /identity/)
  assert.equal(calls, 0)
  const event = { phone, event_id: message.id, timestamp: message.created_at, text: message.content, consent: false }
  await assert.rejects(app.event({ ...event, text: '50 cement' }), /unverified/)
  chat.manual_reply_enabled = true
  await assert.rejects(app.event(event), /unverified/)
  assert.equal(app.active(phone), null)
  chat.manual_reply_enabled = false
  message.created_at = new Date(now - 301000).toISOString()
  assert.equal((await app.event({ ...event, timestamp: message.created_at })).ignored, true)
  message.created_at = new Date(now).toISOString()
  assert.equal((await app.event(event)).cms, 'VERIFIED')
  assert.equal(app.active(phone).consent, false)
  assert.equal(app.active(phone).due, null)
  assert.equal(contact.custom_fields.whatsapp_consent, false)
  assert.equal((await app.event(event)).duplicate, true)
  contact.custom_fields.whatsapp_consent = true
  message.created_at = new Date(now + 1000).toISOString()
  message.id = 'second'
  await app.event({ ...event, phone, event_id: message.id, timestamp: message.created_at })
  assert.equal(app.active(phone).due, null)
  assert.equal(contact.custom_fields.whatsapp_consent, false)
  app.db.close()
  console.log('PASS engine only: sales body rejected, mismatch/manual blocked, matched test history deduplicated, explicit refusal wins')
}

routing().then(boundary).catch((e) => {
  console.error(e)
  process.exitCode = 1
})
