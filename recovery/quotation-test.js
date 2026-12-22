const assert = require('node:assert/strict')
const { build } = require('./engine')
const { fields } = require('./kipps')
const { callback } = require('./growth')
const catalog = process.env.MATRIX_FIXTURES
assert.ok(catalog, 'Run node recovery/isolated.js')
const phone = '+12025550181'
const start = Date.parse('2026-12-20T05:00:00Z')
const iso = at => new Date(at).toISOString()
const env = { MODE: 'demo', LIVE_SEND: 'false', QUIET_START: 20, QUIET_END: 9 }

function workflow() {
  const wf = require('../workflows/11_matrix_sales.json')
  const code = name => wf.nodes.find(n => n.name === name).parameters.jsCode
  const calculate = new Function('$', '$input', '$execution', code('Calculate'))
  const reply = new Function('$', code('Reply'))
  const product = { product_id: 'P001', product_name: 'Cement', unit_price: 350, min_order_qty: 20, unit: 'Bag' }
  const stock = { product_id: 'P001', available_stock: 400 }
  function run(body, products = [product], inventory = [stock]) {
    const nodes = { Webhook: { body }, Catalog: { products } }
    const select = name => ({ first: () => ({ json: nodes[name] }) })
    nodes.Calculate = calculate(select, { all: () => inventory.map(json => ({ json })) }, { id: 'fixture' })[0].json
    return reply(select)[0].json
  }
  assert.equal(run({}).status, 'PRODUCT')
  assert.equal(run({ product: 'Cement' }).status, 'QUANTITY')
  const request = { product: 'Cement', quantity: 100, billing: 'PREVIEW' }
  const preview = run(request)
  assert.equal(preview.status, 'ESTIMATE')
  assert.match(preview.message, /^Estimate/)
  assert.equal(preview.quotation_id, undefined)
  const approved = { ...request, billing: 'QUOTE|Test Shop|SKIP|Jaipur|' + preview.total_amount }
  assert.equal(run(approved, [{ ...product, unit_price: 360 }]).status, 'PRICE_CHANGED')
  assert.equal(run(approved, [product], [stock, stock]).status, 'UNVERIFIED')
  assert.equal(run(approved, [product], [{ ...stock, available_stock: 50 }]).status, 'QUANTITY')
  for (const unit_price of ['', 'NaN', 0, -1, '350.001', true])
    assert.equal(run(approved, [{ ...product, unit_price }]).status, 'UNVERIFIED')
  const q = run(approved)
  assert.equal(q.status, 'GENERATED')
  assert.equal(q.total_amount, 35000)
  assert.ok(q.message.includes(q.quotation_id))
  assert.match(q.message, /Test Shop · Jaipur\nCement · 100 bags × INR 350 = INR 35,000/)
  assert.match(q.message, /before taxes and delivery.*\nValid until .*IST. Stock is not reserved/)
  assert.doesNotMatch(q.message, /estimate/i)
  assert.equal(q.gstin, undefined)
  assert.equal(wf.connections['Save needed'].main[0][0].node, 'Quotation file')
  assert.equal(wf.connections['Save quotation'].main[0][0].node, 'Reply')
  console.log('PASS exported Calculate and Reply: missing inputs, preview, invalid price/stock, revised price, quotation')
  return q
}

async function direct() {
  let now = start, id = 0
  const app = build(':memory:', catalog, env, async () => assert.fail('unexpected transport'), () => now)
  const state = () => app.active(phone)
  const say = (text, consent = true, lag = 0) => app.event({
    phone, text, consent, timestamp: iso((now += 1000) - lag).slice(0, -1), event_id: String(++id),
  })
  assert.match((await say('Cement product details')).message, /Minimum 20/)
  assert.equal(state().due, null)
  assert.match((await say('send quotation')).message, /What quantity/)
  const estimate = await say('price for 100 bags')
  assert.match(estimate.message, /^Estimate/)
  assert.equal(estimate.quotation_id, undefined)
  now += 60000
  const q = await say('send quotation', true, 45000)
  assert.ok(q.message.includes(q.quotation_id))
  assert.equal(q.amount, 35000)
  assert.equal(state().due, now + 120000)
  assert.equal(state().inbound, now - 45000)
  assert.equal((await say('send quotation')).quotation_id, q.quotation_id)
  assert.equal(app.db.prepare('SELECT count(*) n FROM quotes').get().n, 1)
  const revised = await say('quote for 50 cement')
  assert.notEqual(revised.quotation_id, q.quotation_id)
  assert.equal(revised.amount, 17500)
  assert.equal(app.stock('P001'), 400)
  for (const text of ['quote for 0 cement', 'quote for 20.5 bags', 'quote for 20 or 30 bags']) {
    const invalid = await say(text)
    assert.equal(invalid.quotation_id, undefined)
    assert.match(invalid.message, /whole quantity/)
    assert.equal(state().due, null)
  }
  await say('quote 50 cement')
  console.log('PASS details -> missing quantity -> estimate -> local quote -> repeat -> revised quantity')
  await say('remind me in 10 minutes')
  assert.equal(state().due, now + 600000)
  assert.equal(state().qty, 50)
  await say('remind me at 3 pm')
  assert.equal(iso(state().due), '2026-12-20T09:30:00.000Z')
  assert.ok(!state().contactTime)
  assert.equal(iso(callback('tomorrow at 15:30', start)), '2026-12-21T10:00:00.000Z')
  assert.equal(iso(callback('at 9 am', start)), '2026-12-21T03:30:00.000Z')
  await say('remind me later')
  assert.equal(state().due, null)
  await say('send quotation', false)
  assert.equal(state().due, null)
  await say('stop', false)
  await say('quote 100 cement')
  assert.equal(state().status, 'OPT_OUT')
  assert.equal(state().due, null)
  app.db.close()
  console.log('PASS relative callbacks, IST dates, pause, refusal and sticky opt-out')
}

async function observed(q) {
  let now = start
  const f = { whatsapp_consent: true, sales_stage: 'QUALIFIED' }
  const c = { phone_number: phone, id: 'fixture', tags: [], custom_fields: f }
  const chat = { phone_number: phone, whatsapp_agent_uuid: 'fixture', manual_reply_enabled: false, messages: [] }
  const add = (role, content, at) => chat.messages.push({
    role, content, id: String(chat.messages.length + 1), created_at: at, reply_type: 'ai', delivery_status: 'sent',
  })
  const call = async (url, method, data) => {
    if (url.includes('conversation-by-number')) return { results: [structuredClone(chat)] }
    if (url.includes('templates/')) return []
    if (url.includes('custom-fields')) return Object.keys(fields({})).map(name => ({ name }))
    if (url.includes('?search=')) return { results: [c] }
    assert.ok(url.endsWith('/contacts/fixture/'))
    if (method === 'PATCH') {
      Object.assign(f, data.custom_fields)
      c.tags = data.tags
    }
    return structuredClone(c)
  }
  const app = build(':memory:', catalog, { ...env, SYNC_CMS: 'true', FIELD_KEY: 'name', REMINDER_OWNER: 'kipps',
    AGENT_SCOPE: 'all', AGENT_ID: 'fixture', GROWTH_START: iso(start), FAIL_FAST: 'test' }, call, () => now)
  const state = () => app.active(phone)
  const tick = async seconds => {
    now = start + seconds * 1000
    return (await app.tick()).previews.length
  }
  add('user', 'quote for 100 cement', iso(start))
  await tick(0)
  assert.equal(state().due, null)
  add('assistant', 'Technical problem verifying stock. Retry?', iso(start + 15000))
  await tick(40)
  assert.equal(state().replyOutcome, 'VERIFICATION_FAILED')
  assert.equal(state().due, null)
  assert.equal(state().estimate, null)
  assert.equal(await tick(150), 0)
  assert.equal(app.stats().reminderLifecycle.PREVIEW, undefined)
  add('assistant', q.message, '2026-12-20T10:33:00+05:30')
  await tick(180)
  assert.equal(state().due, start + 300000)
  assert.equal(app.stats().inbox.rows[0].due, iso(state().due))
  assert.equal(f.quotation_id, undefined)
  assert.equal(state().quote, null)
  assert.equal(state().reply, q.message)
  assert.equal(app.db.prepare('SELECT count(*) n FROM quotes').get().n, 0)
  assert.equal(app.stats().reminderLifecycle.SCHEDULED, 1)
  add('assistant', 'Any changes?', '2026-12-20T05:03:40')
  await tick(220)
  assert.equal(state().due, start + 340000)
  assert.equal(await tick(339), 0)
  assert.equal(await tick(340), 1)
  assert.equal(await tick(341), 0)
  assert.equal(app.stats().reminderLifecycle.PREVIEW, 1)
  console.log('PASS observed history: no premature timer, offset and UTC reply anchors, due boundary, one preview')
  add('user', 'price too high', iso(start + 370000))
  await tick(371)
  assert.equal(state().due, null)
  add('assistant', 'What is your target?', iso(start + 390000))
  await tick(402)
  assert.equal(state().due, start + 510000)
  delete f.whatsapp_consent
  await tick(435)
  assert.equal(state().due, null)
  f.whatsapp_consent = true
  f.sales_stage = 'ORDER_CONFIRMED'
  assert.equal(await tick(511), 0)
  assert.equal(state().due, null)
  f.sales_stage = 'QUALIFIED'
  add('user', 'quote for 30 cement', iso(start + 520000))
  add('assistant', 'Which billing name?', iso(start + 521000))
  add('assistant', 'Still interested?', iso(start + 522000))
  const receipt = chat.messages.at(-1)
  receipt.reply_type = 'follow_up'
  receipt.delivery_status = 'accepted'
  await tick(550)
  assert.equal(app.stats().reminderLifecycle.ACCEPTED, 1)
  assert.equal(state().status,'FOLLOWUP_1_ACCEPTED')
  receipt.delivery_status = 'sent'
  await tick(581)
  assert.equal(app.stats().reminderLifecycle.SENT, 1)
  receipt.delivery_status = 'failed'
  await tick(612)
  await tick(644)
  assert.equal(app.stats().reminderLifecycle.FAILED, 1)
  assert.equal(state().due,null)
  assert.equal(state().status,'DELIVERY_FAILED')
  app.db.close()
  console.log('PASS reply cancels prior timer, new response reschedules, missing CMS consent and closure suppress')
}

direct().then(() => observed(workflow())).catch(error => {
  console.error(error)
  process.exitCode = 1
})
