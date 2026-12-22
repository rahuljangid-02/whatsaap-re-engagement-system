/* Standalone replay. This file never imports credentials or opens a network connection. */
const assert = require('node:assert/strict')
const { build } = require('./engine')
const { fields } = require('./kipps')
const day = 86400000
const phone = '+12025550130',
  other = '+12025550131',
  staff = '+12025550132'
const defaults = { MODE: 'demo', QUIET_END: 9, QUIET_START: 20, REORDER_OPT_IN: 'true' }
const start = Date.parse('2026-12-19T05:00:00Z')
const stamp = (t) => new Date(t).toISOString()
const catalog = process.env.MATRIX_FIXTURES || require('node:path').join(__dirname, '../data')
async function replay() {
  let now = start
  const contacts = [phone, other, staff].map((number, i) => ({
    phone_number: number,
    id: 'c' + i,
    tags: [],
    first_name: 'Retailer',
    custom_fields: {
      city: 'Jaipur',
      business_name: 'Test ' + i,
      whatsapp_consent: i !== 1,
      sales_stage: 'QUALIFIED',
    },
  }))
  const chats = contacts.map((c, i) => ({
    phone_number: c.phone_number,
    whatsapp_agent_uuid: 'matrix',
    manual_reply_enabled: i === 2,
    messages: [],
  }))
  const env = {
    ...defaults,
    TEST_PHONE: staff,
    TEST_CONSENT: 'true',
    AGENT_ID: 'matrix',
    AGENT_SCOPE: 'all',
    GROWTH_START: stamp(start),
    REMINDER_OWNER: 'kipps',
    SYNC_CMS: 'true',
    FIELD_KEY: 'name',
    LIVE_SEND: 'false',
  }
  const call = async (url, method = 'GET', data) => {
    if (url.includes('/templates/')) return []
    if (url.includes('conversation-by-number')) return { results: structuredClone(chats) }
    if (url.includes('custom-fields')) return Object.keys(fields({})).map((name) => ({ name }))
    if (url.includes('contacts/?search='))
      return { results: contacts.filter((c) => url.includes(c.phone_number.slice(1))) }
    const c = contacts.find((r) => url.endsWith('/' + r.id + '/'))
    if (!c) throw Error('Unexpected request')
    if (method === 'PATCH') Object.assign(c, structuredClone(data))
    return structuredClone(c)
  }
  const app = build(':memory:', catalog, { ...env, FAIL_FAST: 'test' }, call, () => now)
  const say = (content, n = 0, role = 'user', extra = {}) => {
    const m = { content, role, id: crypto.randomUUID(), created_at: stamp(now), ...extra }
    chats[n].messages.push(m)
    return m
  }
  const scan = async (seconds = 31) => {
    now += seconds * 1000
    await app.refresh()
    assert.equal(app.stats().inbox.state, 'checked')
    assert.ok(app.stats().inbox.rows.every((r) => !r.reason.includes('unavailable')))
  }
  const state = () => app.active(phone)
  const stock = app.stock('P001')
  now -= 60000
  say('confirm order')
  now = start
  await scan()
  assert.equal(state(), null)
  say('100 cement')
  say('cement 50 bags', 1)
  say('100 cement', 2)
  await scan()
  assert.equal(app.active(staff), null)
  assert.equal(app.active(other).consent, false)
  assert.equal(app.active(other).due, null)
  assert.equal(state().city, 'Jaipur')
  assert.equal(state().name, 'Test 0')
  assert.equal(state().quote, null)
  // Seed an independently verified quote in the synthetic database for the
  // operator / discount replay. Inbox polling cannot create that evidence.
  const fixture = state()
  fixture.verification = 'VERIFIED'
  const product = {product_id:'P001',product_name:'Cement',unit:'Bag',unit_price:350,min_order_qty:20}
  require('./dialog').quote(fixture, product, stock, now, 35000)
  assert.equal(fixture.quote.total, 3500000)
  app.db.prepare('INSERT INTO quotes VALUES(?,?,?)').run(fixture.quote.id,fixture.id,JSON.stringify(fixture.quote))
  app.db.prepare('UPDATE journeys SET state=? WHERE id=?').run(JSON.stringify(fixture),fixture.id)
  assert.equal(contacts[0].custom_fields.sales_stage, 'QUALIFIED')
  assert.equal(contacts[0].custom_fields.quoted_amount, undefined)
  console.log(
    '1  Simulated chats · 100 cement bags · ₹35,000 · other retailer has no consent · manual chat excluded',
  )
  say('Estimate ₹35,000', 0, 'assistant', { reply_type: 'ai', delivery_status: 'read' })
  await scan(125)
  await app.tick()
  assert.equal(app.stats().first, 0)
  assert.equal(app.stats().risk, 35000)
  const first = say('Continue?\n1. Resume\n2. Discuss price\nMatrix follow-up', 0, 'assistant', {
    reply_type: 'ai',
    message_id: 'first',
    delivery_status: 'delivered',
  })
  await scan()
  assert.equal(app.stats().reminderLifecycle.DELIVERED, 1)
  first.delivery_status = 'read'
  await scan()
  assert.equal(app.stats().first, 1)
  assert.equal(app.stats().delivery[0].status, 'READ')
  assert.equal(app.stats().reminderLifecycle.READ, 1)
  first.delivery_status = 'sent'
  await scan()
  assert.equal(app.stats().reminderLifecycle.READ, 1)
  assert.equal(app.stats().first, 1)
  await scan(65)
  say('6. Later\n7. Close\nMatrix follow-up', 0, 'assistant', {
    reply_type: 'ai',
    message_id: 'second',
    delivery_status: 'delivered',
  })
  await scan()
  await scan()
  assert.equal(app.stats().second, 1)
  assert.equal(state().due, null)
  console.log('2  Simulated reminders · one read · one delivered · two-message limit reached')
  say('Discuss price')
  await scan()
  assert.equal(state().reason, 'PRICE_HIGH')
  say('10% discount')
  await scan()
  assert.equal(state().offer, 33250)
  assert.match(contacts[0].custom_fields.pending_offer, /332\.5 each/)
  assert.equal(app.stock('P001'), stock)
  say('Accept')
  await scan()
  assert.equal(state().quote.total, 3325000)
  assert.equal(app.stats().orders, 0)
  console.log('3  Request 10% · policy caps at 5% · ₹332.50 each · revised total ₹33,250')
  say('Confirm Order')
  await scan()
  assert.ok(state().awaitingOrder)
  const decision = { action: 'confirm', id: state().approval, reference: state().quote.id }
  assert.equal(app.stats().orders, 0)
  await assert.rejects(app.decision({ ...decision, reference: 'wrong' }))
  const result = await app.decision(decision)
  assert.equal(result.cms, 'VERIFIED')
  await assert.rejects(app.decision(decision))
  await scan()
  const stats = app.stats()
  assert.equal(stats.orders, 1)
  assert.equal(app.stock('P001'), stock - 100)
  assert.equal(stats.revenue, 33250)
  assert.equal(stats.recovered, 1)
  assert.equal(stats.responseRate, 100)
  assert.equal(stats.won, 1)
  assert.equal(stats.risk, 0)
  assert.equal(contacts[0].custom_fields.lifetime_revenue, 33250)
  assert.equal(contacts[0].custom_fields.preferred_product, 'Cement')
  assert.equal(contacts[0].custom_fields.recovery_probability, undefined)
  console.log(
    '4  Buyer confirmation + operator verification · one order · ₹33,250 attributed · 100 bags deducted once',
  )
  say('100 cement', 1)
  await scan()
  say('Stop', 1)
  await scan()
  assert.equal(app.active(other).status, 'OPT_OUT')
  assert.equal(contacts[1].custom_fields.whatsapp_consent, false)
  chats[2].manual_reply_enabled = false
  Object.assign(contacts[2].custom_fields, { product_required: 'Cement', required_quantity: 100 })
  say('10% discount', 2)
  await scan()
  assert.ok(!app.active(staff).offer, 'No discount against an unverified enquiry')
  assert.equal(app.active(staff).city, 'Jaipur')
  say('Remind me later at 3 pm', 2)
  await scan()
  assert.equal(new Date(app.active(staff).due).toISOString().slice(11, 16), '09:30')
  say('Stop', 2)
  await scan()
  assert.equal(app.active(staff).due, null)
  console.log('5  Opt-out saved independently · no real messages or live database writes')
  app.db.close()
}
async function scenarios() {
  let now = start
  const create = (mode) =>
    build(
      ':memory:',
      catalog,
      { ...defaults, MODE: mode },
      async () => {
        throw Error('Unexpected network')
      },
      () => now,
    )
  let app = create('production')
  const input = (text, target = phone) =>
    app.event({
      event_id: crypto.randomUUID(),
      phone: target,
      text,
      consent: true,
      timestamp: stamp((now += 1000)),
    })
  const state = () => app.active(phone)
  await input('hi')
  await input('1')
  assert.equal(state().product, 'Cement')
  assert.equal(state().due, now + 30 * 60000)
  await input('100')
  assert.equal(state().due, now + 120 * 60000)
  await input('place order')
  assert.equal(state().due, now + 240 * 60000)
  await input('remind me to reorder')
  await input('Confirm order')
  assert.equal(state().profile.next, null)
  for (let i = 1; i <= 2; i++) {
    now += 7 * day
    await input('100 cement')
    await input('Confirm order')
  }
  assert.equal(state().profile.frequency, 7)
  assert.equal(state().profile.next, now + 7 * day)
  assert.equal(state().profile.lifetime, 105000)
  now += 7 * day
  await app.tick()
  assert.equal(state().reason, 'REPEAT')
  assert.equal(app.stats().orders, 3)
  app.db.close()
  now = start
  app = create('demo')
  await input('500 cement')
  await app.decision({ action: 'restock', id: 'receipt-234567', product: 'P001', quantity: 100 })
  await assert.rejects(
    app.decision({ action: 'restock', id: 'receipt-234567', product: 'P001', quantity: 200 }),
  )
  now += 180000
  assert.equal((await app.tick()).previews.length, 0)
  await input('100 cement', other)
  await input('too high', other)
  await input('₹320', other)
  assert.equal(app.active(other).offer, 33250)
  await input('still high', other)
  await app.decision({ id: app.active(other).approval, action: 'takeover' })
  assert.equal(app.active(other).manual, true)
  await input('confirm order', other)
  assert.equal(app.stats().orders, 0)
  const { interpret, draft } = require('./dialog')
  const products = app.stats().catalog.map((p) => ({ product_id: p.id, product_name: p.product }))
  const s = { quote: { total: 3500000 }, pid: 'P001', lang: 0, reason: 'QUOTE' }
  assert.match(draft(s).message, /\nDiscuss price\nChange quantity/)
  assert.equal(interpret('2', products, s, 'actions').intent, 'PRICE_HIGH')
  assert.equal(interpret('2', products, s, 'catalog').product.product_id, 'P002')
  assert.equal(interpret('2', products, s, 'quantity').qty, 2)
  assert.equal(interpret('1', products, s, 'actions').intent, 'PENDING')
  assert.equal(interpret('7', products, s, 'actions').intent, 'DECLINE')
  assert.equal(interpret('3', products, s, 'billing').qty, 0)
  const { connect } = require('./kipps')
  let posts = 0
  const config = {
    TEMPLATES: JSON.stringify({
      REMIND_0_1: { name: 'quote_en', approved: true, variables: { context: 'message' } },
    }),
  }
  const cms = connect(async (url, method) => {
    if (method === 'POST') posts++
    return [{ name: 'quote_en', status: 'PENDING' }]
  }, config)
  assert.equal(await cms.ready({ ...s, count: 0 }, draft(s)), false)
  assert.equal(posts, 0)
  app.db.close()
  console.log('6  Production timings, purchase history, stock consent, takeover and numbered replies verified')
}
if (require.main === module)
  replay()
    .then(scenarios)
    .catch((e) => {
      console.error(e)
      process.exitCode = 1
    })
module.exports = { replay, scenarios }
