// Offline rehearsal only. No service startup, env loading, webhook, or HTTP transport.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { build } = require('./engine')
const { fields } = require('./kipps')
const workflow = require('../workflows/11_matrix_sales.json')
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'matrix-stage-'))
const file = name => path.join(dir, name)
const start = Date.parse('2026-12-20T05:00:00Z')
const iso = at => new Date(at).toISOString()
const phone = '+12025550181'
const label = 'SYNTHETIC DEMO PRICING | mock CMS and transport | no delivery'
const report = { label, runtime: 'Node harness, not n8n', cases: {} }
fs.mkdirSync(file('matrix-quotes'))
fs.writeFileSync(file('products.csv'), 'product_id,product_name,category,unit,unit_price,min_order_qty\nP001,Cement,Cement,Bag,350,20\n')
fs.writeFileSync(file('inventory.csv'), 'product_id,available_stock\nP001,400\n')

// Execute the four exported Code nodes. Supply the two simple CSV inputs, IF and disk I/O locally.
async function sales() {
  const params = name => workflow.nodes.find(n => n.name === name).parameters
  const next = (name, branch = 0) => workflow.connections[name].main[branch][0].node
  const condition = params('Save needed').conditions.conditions[0]
  assert.equal(condition.leftValue, '={{ $json.status }}')
  assert.equal(condition.operator.operation, 'equals')
  assert.equal(condition.rightValue, 'GENERATED')
  assert.equal(next('Save needed'), 'Quotation file')
  assert.equal(next('Save needed', 1), 'Reply')
  assert.equal(next('Quotation file'), 'Save quotation')
  assert.equal(next('Save quotation'), 'Reply')
  assert.equal(params('Save quotation').operation, 'write')
  const AsyncFunction = (async () => {}).constructor
  const items = json => ({ all: () => [{ json }], first: () => ({ json }) })
  function csv(name) {
    const [header, row] = fs.readFileSync(file(name), 'utf8').trim().split('\n')
    return items(Object.fromEntries(header.split(',').map((key, i) => [key, row.split(',')[i]])))
  }
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [start + 20000])) }
  }
  const nodes = {}
  async function run(name, input) {
    const code = new AsyncFunction('$', '$input', '$execution', 'Date', params(name).jsCode)
    const helpers = { prepareBinaryData: async (bytes, filename) => ({ bytes, filename }) }
    const [out] = await code.call({ helpers }, key => nodes[key], input, { id: 'demo' }, Clock)
    nodes[name] = items(out.json)
    return out
  }
  await run('Catalog', csv('products.csv'))
  async function request(billing) {
    nodes.Webhook = items({ body: { product: 'Cement', quantity: 100, billing } })
    const { json } = await run('Calculate', csv('inventory.csv'))
    if (json.status === condition.rightValue) {
      const { binary } = await run('Quotation file', items(json))
      const { bytes, filename } = binary[params('Save quotation').dataPropertyName]
      assert.match(filename, /^QT-\d+-demo\.json$/)
      const dest = file('matrix-quotes/' + filename)
      fs.writeFileSync(dest, bytes, { flag: 'wx' })
      assert.deepEqual(JSON.parse(fs.readFileSync(dest, 'utf8')), json)
      report.saved = filename
    }
    return (await run('Reply', items(json))).json
  }
  const preview = await request('PREVIEW')
  assert.equal(preview.status, 'ESTIMATE')
  assert.equal(preview.total_amount, 35000)
  assert.deepEqual(fs.readdirSync(file('matrix-quotes')), [])
  // Simulate buyer approval of this exact subtotal. This is not a platform approval signal.
  const answer = await request('QUOTE|Demo Shop|SKIP|Jaipur|' + preview.total_amount)
  const saved = JSON.parse(fs.readFileSync(file('matrix-quotes/' + report.saved), 'utf8'))
  assert.equal(saved.status, 'GENERATED')
  assert.equal(saved.quotation_id, answer.quotation_id)
  assert.equal(saved.message, answer.message)
  assert.equal(saved.total_amount, preview.total_amount)
  assert.deepEqual(fs.readdirSync(file('matrix-quotes')), [report.saved])
  report.sales = { preview: preview.status, response: answer }
  console.log('PASS preview -> generated -> temporary JSON readback -> Reply', answer.quotation_id)
  return saved
}

async function journey(scenario, saved) {
  let now = start
  const consent = scenario !== 'noConsent'
  const log = report.cases[scenario] = { consent, ticks: [], cms: [], sends: [] }
  const contact = { id: 'fixture', phone_number: phone, tags: [],
    custom_fields: { business_name: 'Demo Shop', whatsapp_consent: consent } }
  const chat = { phone_number: phone, whatsapp_agent_uuid: 'fixture', manual_reply_enabled: false, messages: [] }
  const add = (role, content) => {
    const m = { id: scenario + '-' + chat.messages.length, role, content, created_at: iso(now) }
    chat.messages.push(m)
    return { phone, text: content, event_id: m.id, timestamp: m.created_at }
  }
  const unexpected = []
  async function mock(url, method = 'GET', body) {
    if (url.includes('conversation-by-number')) return { results: structuredClone([chat]) }
    if (url.includes('custom-fields')) return Object.keys(fields({})).map(name => ({ name }))
    if (url.includes('contacts/?search=')) return { results: [structuredClone(contact)] }
    if (url.endsWith('/contacts/fixture/')) {
      if (method === 'PATCH') {
        Object.assign(contact, structuredClone(body))
        log.cms.push({ at: iso(now), ...structuredClone(contact.custom_fields) })
      }
      return structuredClone(contact)
    }
    if (url.includes('/templates/')) return [{ name: 'fixture_quote', status: 'APPROVED' }]
    if (url.endsWith('/send-template/') && method === 'POST') {
      log.sends.push({ at: iso(now), ...body })
      return { message_id: 'mock-1', status: 'accepted' }
    }
    unexpected.push(method)
    throw Error('Unexpected mock operation')
  }
  // Exercise the send branch only inside this isolated process. All calls terminate at mock().
  const app = build(scenario === 'sale' ? file('journey.sqlite') : ':memory:', dir, {
    MODE: 'demo', REMINDER_OWNER: 'n8n', LIVE_SEND: 'true', SYNC_CMS: 'true', KIPPS_QUIET_DISABLED: 'true',
    FIELD_KEY: 'name', TEST_PHONE: phone, TEST_CONSENT: String(consent), AGENT_ID: 'fixture',
    QUIET_START: 20, QUIET_END: 9,
    TEMPLATES: JSON.stringify({ REMIND_0_1: { approved: true, name: 'fixture_quote', variables: { context: 'message' } } }),
  }, mock, () => now)
  const state = () => app.active(phone)
  const tick = async (ms, expected) => {
    now = start + ms
    const result = await app.tick()
    assert.equal(result.blocked, undefined)
    log.ticks.push({ at: iso(now), due: state().due ? iso(state().due) : null, requests: log.sends.length })
    assert.equal(log.sends.length, expected)
  }
  try {
    const input = add('user', 'Quote for 100 cement')
    const local = await app.event(input)
    assert.equal(local.cms, 'VERIFIED')
    assert.equal(contact.custom_fields.sales_stage, 'QUOTATION_SENT')
    assert.equal(state().pid, saved.product_id)
    assert.equal(state().qty, saved.quantity)
    assert.equal(local.amount, saved.total_amount)
    assert.notEqual(local.quotation_id, saved.quotation_id)
    log.link = { source: 'fixture pairing only', event: input.event_id, sales: saved.quotation_id,
      journey: local.enquiry_id, localQuote: local.quotation_id }
    now = start + 35000
    add('assistant', 'Demo pricing\n' + saved.message)
    await tick(35000, 0)
    assert.equal(state().replyAt, now)
    assert.equal(state().due, consent ? start + 155000 : null)
    if (scenario === 'sale') {
      await tick(120000, 0)
      await tick(154999, 0)
      await tick(155000, 1)
      await tick(155000, 1)
      assert.equal(log.sends[0].to, phone)
      assert.match(log.sends[0].parameters.context, /Demo Shop.*100.*Cement.*35000/)
      assert.equal(contact.custom_fields.followup_count, 1)
      assert.equal(contact.custom_fields.sales_stage, 'FOLLOW_UP_PENDING')
      now += 10000
      await app.event(add('user', 'place order'))
      assert.equal(state().reason, 'PENDING')
      assert.equal(app.stats().orders, 0)
      now += 10000
      const confirm = add('user', 'Confirm Order')
      const order = await app.event(confirm)
      assert.equal(order.cms, 'VERIFIED')
      assert.equal((await app.event(confirm)).duplicate, true)
      await tick(400000, 1)
      const f = contact.custom_fields
      assert.equal(f.enquiry_id, local.enquiry_id)
      assert.equal(f.quotation_id, local.quotation_id)
      assert.equal(f.order_id, order.order_id)
      assert.equal(f.sales_stage, 'ORDER_CONFIRMED')
      assert.equal(f.reengagement_status, 'RECOVERED')
      assert.equal(f.recovered_revenue, 35000)
      assert.equal(app.stats().orders, 1)
      assert.equal(app.stats().recovered, 1)
      assert.equal(app.stock('P001'), 300)
      assert.equal(state().due, null)
      log.order = app.db.prepare('SELECT * FROM orders').get()
      log.receipt = app.db.prepare('SELECT * FROM receipts').get()
      assert.equal(log.receipt.status, 'ACCEPTED')
      log.stock = app.stock('P001')
    } else {
      now = start + 140000
      if (scenario !== 'noConsent') {
        add('user', { optOut: 'Stop', reply: 'Discuss price', closed: 'not interested' }[scenario])
        await tick(140000, 0)
      }
      await tick(155000, 0)
      await tick(155000, 0)
      if (scenario === 'reply') {
        assert.equal(state().reason, 'PRICE_HIGH')
        assert.equal(state().due, start + 260000)
      } else {
        assert.equal(state().due, null)
        if (scenario === 'closed') assert.equal(state().stage, 'LOST')
        if (scenario === 'optOut') assert.equal(contact.custom_fields.reengagement_status, 'OPT_OUT')
        if (scenario !== 'closed') assert.equal(state().consent, false)
      }
      assert.equal(app.stats().orders, 0)
    }
    assert.deepEqual(unexpected, [])
    log.history = chat.messages
    console.log('PASS', scenario, 'mock requests', log.sends.length, 'orders', app.stats().orders)
  } finally {
    app.db.close()
  }
}

async function main() {
  console.log(label, dir)
  const saved = await sales()
  for (const scenario of ['sale', 'optOut', 'reply', 'closed', 'noConsent']) await journey(scenario, saved)
  fs.writeFileSync(file('evidence.json'), JSON.stringify(report, null, 2))
  console.table(report.cases.sale.ticks)
  console.log('PASS evidence', file('evidence.json'))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
