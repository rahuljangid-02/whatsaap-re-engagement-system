const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path')
const { build } = require('./engine'),
  { fields, normalize } = require('./kipps')
const phone = '+12025550187'
const results = []
async function main() {
  let now = Date.parse('2026-12-19T05:30:00Z'),
    contact,
    latest,
    bad = false,
    fail = false,
    attempts = [],
    creates = 0
  const templates = {}
  for (const [strategy, n] of [
    ['REMIND', 1],
    ['RESUME_ENQUIRY', 2],
    ['DISCUSS_PRICE', 1],
    ['COUNTER_OFFER', 1],
  ])
    templates[strategy + '_0_' + n] = { name: 'test' + n, approved: true, variables: { context: 'message' } }
  const env = {
    REMINDER_OWNER: 'n8n',
    TEST_PHONE: phone,
    TEST_CONSENT: 'true',
    AGENT_ID: 'test',
    TEMPLATES: JSON.stringify(templates),
    KIPPS_QUIET_DISABLED: 'true',
    SYNC_CMS: 'true',
    FIELD_KEY: 'name',
    MODE: 'demo',
    LIVE_SEND: 'true',
    QUIET_START: 20,
    QUIET_END: 9,
  }
  const call = async (url, method = 'GET', data) => {
    if (url.includes('/templates/'))
      return [
        { name: 'test1', status: 'approved' },
        { name: 'test2', status: 'approved' },
      ]
    if (url.includes('conversation-by-number'))
      return {
        results: [
          {
            phone_number: phone,
            profile_name: 'Test Retail',
            whatsapp_agent_uuid: 'test',
            manual_reply_enabled: false,
            messages: [latest],
          },
        ],
      }
    if (url.includes('send-template')) {
      attempts.push(data)
      if (fail) throw Error('network')
      return { message_id: String(attempts.length) }
    }
    if (bad) throw Error('kipps 500')
    if (url.includes('custom-fields')) return Object.keys(fields({})).map((name) => ({ name }))
    if (url.includes('?search=')) return { results: contact ? [contact] : [] }
    if (method === 'POST') {
      creates++
      contact = { id: 'c', ...data, tags: ['old'], custom_fields: { other: 'keep' } }
    }
    if (method === 'PATCH') contact = { ...contact, ...data }
    return structuredClone(contact)
  }
  const store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-')), 'test.sqlite')
  const start = () => build(store, path.resolve('data'), env, call, () => now)
  let app = start()
  function input(text) {
    now += 1000
    latest = { id: crypto.randomUUID(), role: 'user', created_at: new Date(now).toISOString(), content: text }
    return { phone, name: 'Test Retail', timestamp: latest.created_at, event_id: latest.id, text }
  }
  const say = (text) => app.event(input(text)),
    wait = async (m) => {
      now += 60000 * m
      return app.tick()
    },
    state = () => app.active(phone)
  function pass(n, name) {
    results.push([n, name])
    console.log('PASS', n, name)
  }
  const stock = app.stock('P001')
  const e = input('I need 100 bags of cement'),
    q = await app.event(e)
  assert.equal(creates, 1)
  pass(1, 'Create contact')
  assert.equal(normalize('0091 99999 88888'), normalize('9999988888'))
  assert.equal(q.cms, 'VERIFIED')
  assert.equal(contact.custom_fields.sales_stage, 'QUOTATION_SENT')
  assert.equal(contact.custom_fields.other, 'keep')
  assert.ok(contact.tags.includes('old'))
  pass(3, 'CMS field and tag merge')
  assert.equal(contact.custom_fields.last_customer_message_at, e.timestamp)
  pass(4, 'Activity sync')
  assert.equal(state().pid, 'P001')
  pass(5, 'Product')
  assert.equal(stock, app.stock('P001'))
  pass(6, 'Stock check')
  assert.equal(q.amount, 35000)
  pass(7, 'Quote')
  assert.equal((await app.event(e)).duplicate, true)
  pass(23, 'Webhook replay')
  await wait(1)
  assert.equal(attempts.length, 0)
  await wait(1)
  assert.ok(state().abandoned)
  pass(8, 'Inactivity')
  assert.match(attempts[0].parameters.context, /Test Retail.*100.*Cement/)
  assert.equal(contact.custom_fields.followup_count, 1)
  assert.equal(contact.custom_fields.sales_stage, 'FOLLOW_UP_PENDING')
  pass(9, 'First reminder')
  app.db.close()
  app = start()
  assert.equal(state().count, 1)
  pass(24, 'SQLite reopen')
  await wait(2)
  await wait(2)
  assert.equal(attempts.length, 2)
  assert.notEqual(attempts[0].parameters.context, attempts[1].parameters.context)
  pass(10, 'Distinct second and cap')
  await say('Your price is too high')
  assert.equal(state().reason, 'PRICE_HIGH')
  pass(12, 'Price objection')
  assert.equal(creates, 1)
  pass(2, 'Existing contact')
  assert.equal((await say('Can you give 4% discount?')).strategy, 'OFFER_DISCOUNT')
  assert.equal(state().offer, 33600)
  pass(13, '4% authorized')
  assert.equal((await say('10% discount')).strategy, 'COUNTER_OFFER')
  assert.equal(state().offer, 33250)
  pass(14, '10% counter')
  const revised = await say('Accept')
  assert.notEqual(revised.quotation_id, q.quotation_id)
  assert.equal(revised.amount, 33250)
  assert.equal(contact.custom_fields.quoted_amount, 33250)
  assert.equal(contact.custom_fields.quotation_id, revised.quotation_id)
  const order = await say('Confirm Order')
  assert.ok(order.order_id)
  pass(16, 'Confirmation')
  await say('Confirm Order')
  assert.equal(app.stats().orders, 1)
  pass(17, 'Duplicate order')
  assert.equal(app.stock('P001'), stock - 100)
  pass(18, 'Single deduction')
  assert.equal(app.stats().revenue, 33250)
  assert.equal(app.stats().responseRate, 100)
  pass(25, 'Recovery attribution')
  await wait(3)
  assert.equal(attempts.length, 2)
  assert.equal(contact.custom_fields.reengagement_status, 'RECOVERED')
  assert.equal(contact.custom_fields.order_id, order.order_id)
  assert.equal(contact.custom_fields.quotation_id, revised.quotation_id)
  assert.equal(contact.custom_fields.recovered_revenue, 33250)
  assert.equal(contact.custom_fields.sales_stage, 'ORDER_CONFIRMED')
  console.log('Mock CMS readback: QUOTATION_SENT -> 2 mock reminders -> price reply -> revised quote -> ORDER_CONFIRMED / RECOVERED INR 33250')
  pass(26, 'Local recovery with mocked APIs')
  await say('100 bags cement')
  await wait(1.5)
  await say('price too high')
  await wait(0.6)
  assert.equal(attempts.length, 2)
  pass(11, 'Inbound cancels due time')
  await say('discount 10%')
  await say('still high')
  assert.ok(state().approval)
  await assert.rejects(app.decision({ id: state().approval, action: 'approve', unitPaise: 32000 }))
  await app.decision({ id: state().approval, action: 'approve', unitPaise: 33250 })
  assert.equal(state().stage, 'QUOTATION_SENT')
  pass(15, 'Escalation and price floor')
  await say('not interested')
  assert.equal(state().due, null)
  pass(19, 'Rejection')
  bad = true
  assert.equal((await say('100 cement')).cms, 'PENDING')
  bad = false
  fail = true
  await wait(3)
  assert.equal(state().count, 0)
  assert.equal(attempts.length, 3)
  await wait(3)
  assert.equal(attempts.length, 3)
  pass(22, 'CMS retry and ambiguous send suppression')
  await say('stop')
  assert.equal(state().status, 'OPT_OUT')
  await wait(5)
  assert.equal(attempts.length, 3)
  pass(20, 'Opt out')
  app.db.close()
  // Previewed with sending off, then switched to live: the reminder must still go out once.
  fail = false
  contact = undefined
  const switched = path.join(path.dirname(store), 'switch.sqlite')
  const open = (flag) => build(switched, path.resolve('data'), { ...env, LIVE_SEND: flag }, call, () => now)
  const sentBefore = attempts.length
  app = open('false')
  await say('100 bags cement')
  assert.equal((await wait(3)).previews.length, 1)
  assert.equal(attempts.length, sentBefore)
  app.db.close()
  app = open('true')
  await app.tick()
  await app.tick()
  assert.equal(attempts.length, sentBefore + 1)
  assert.equal(state().count, 1)
  pass(45, 'Preview does not block the live reminder')
  let calls = 0
  const ai = require('./ai').classifier(
    async () => {
      calls++
      throw Error('ai 429')
    },
    () => now,
  )
  await ai({})
  await ai({})
  assert.equal(calls, 1)
  pass(21, 'Gemini cooldown')
  app.db.close()
  app = build(
    ':memory:',
    'data',
    { ...env, LIVE_SEND: 'false', SYNC_CMS: 'false' },
    async () => {
      throw Error('unexpected network')
    },
    () => now,
  )
  const local = (p, text) => app.event({ ...input(text), phone: p, consent: true })
  const other = '+12025550188'
  await local(phone, '300 cement')
  await local(other, '300 cement')
  await Promise.all([local(phone, 'Confirm order'), local(other, 'Confirm order')])
  assert.equal(app.stock('P001'), stock - 300)
  assert.equal(app.stats().orders, 1)
  assert.equal(app.stats().recovered, 0)
  pass(27, 'Competing orders and direct sale')
  await local(other, 'सीमेंट 50 बोरी')
  assert.equal(app.active(other).lang, 1)
  await local(other, 'baad mein')
  assert.equal(app.active(other).due, null)
  await local(other, '50 cement chahiye')
  assert.equal(app.active(other).lang, 2)
  assert.equal((await wait(3)).previews.length, 1)
  assert.equal((await wait(3)).previews.length, 0)
  pass(28, 'Hindi, Hinglish, pause and dry-run deduplication')
  await app.event({ ...input('100 cement'), phone, consent: false })
  assert.equal(app.active(phone).due, null)
  pass(29, 'No consent')
  await local(phone, 'remind me later in 10 minutes')
  assert.equal(app.active(phone).due, now + 600000)
  pass(30, 'Requested callback time')
  now += 86400000
  await app.tick()
  assert.equal(app.active(phone).due, null)
  pass(31, 'Expired quote suppressed')
  now = Date.parse('2026-12-21T18:30:00Z')
  await local(phone, '100 cement')
  assert.equal((await wait(3)).previews.length, 0)
  pass(32, 'Quiet hours in India')
  assert.equal(
    await require('./ai').classifier(
      async () => ({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }),
      () => now,
    )({}),
    undefined,
  )
  pass(33, 'Invalid AI decision')
  app.db.close()
  now = Date.parse('2026-12-22T06:00:00Z')
  app = build(
    ':memory:',
    'data',
    { ...env, LIVE_SEND: 'false', SYNC_CMS: 'false', REORDER_OPT_IN: 'true', DELAY_MINUTES: '{"REPEAT":5}' },
    async () => {},
    () => now,
  )
  await local(phone, '500 cement')
  await local(phone, 'notify me when available')
  assert.equal((await wait(3)).previews.length, 0)
  const receipt = { action: 'restock', id: 'receipt-000001', quantity: 100, product: 'P001' }
  await app.decision(receipt)
  await app.decision(receipt)
  assert.equal(app.stock('P001'), stock + 100)
  assert.equal((await wait(1)).previews[0].strategy, 'RESTOCK_NOTIFICATION')
  pass(34, 'Idempotent restock preview')
  await local(other, '100 cement')
  await local(other, 'remind me to reorder')
  await local(other, 'confirm order')
  await wait(6)
  assert.equal(app.active(other).reason, 'REPEAT')
  assert.equal(app.stats().orders, 1)
  pass(35, 'Opt-in replenishment opens separate enquiry')
  app.db.close()
  app = build(
    ':memory:',
    'data',
    { ...env, LIVE_SEND: 'false', SYNC_CMS: 'false' },
    async () => {},
    () => now,
  )
  await local(phone, '100 cement')
  app.db.exec("UPDATE journeys SET state=json_set(state,'$.due',null)")
  assert.equal((await wait(1)).previews.length, 0)
  assert.equal((await wait(1)).previews.length, 1)
  assert.equal((await wait(1)).previews.length, 0)
  pass(36, 'Open quote recovers missing timer without duplicate or premature reminder')
  await local(phone, 'remind me later')
  assert.equal((await wait(5)).previews.length, 0)
  await local(phone, 'not interested')
  assert.equal((await wait(5)).previews.length, 0)
  pass(37, 'Stage recovery respects explicit pause and rejection')
  app.db.close()
  app = build(
    ':memory:',
    'data',
    { ...env, REMINDER_OWNER: 'kipps', LIVE_SEND: 'true', SYNC_CMS: 'false' },
    async () => {
      throw Error('unexpected network')
    },
    () => now,
  )
  await local(phone, '100 cement')
  assert.equal((await wait(3)).previews.length, 1)
  assert.equal(app.stats().live, false)
  assert.equal(app.stats().reminderOwner, 'kipps')
  pass(38, 'Kipps owns reminders even if the n8n send flag is accidentally enabled')
  app.db.close()
  const { retailerProfile } = require('./kipps')
  const saved = {
    first_name: 'Anita',
    last_name: 'Rao',
    custom_fields: { business_name: 'Rao Traders', city: 'Jaipur' },
  }
  assert.deepEqual(retailerProfile(saved), { name: 'Rao Traders', city: 'Jaipur' })
  assert.deepEqual(retailerProfile({ ...saved, custom_fields: { city: 'Jaipur' } }), {
    name: 'Anita Rao',
    city: 'Jaipur',
  })
  pass(39, 'Prefer business name, then saved contact name with city')
  assert.deepEqual(retailerProfile({ first_name: 'Anita', custom_fields: { city: 'Pickup' } }), {
    name: 'Anita',
    city: '',
  })
  assert.deepEqual(
    retailerProfile({ first_name: 'Retailer', custom_fields: { business_name: 'N/A', city: 'Delhi' } }),
    { name: '', city: 'Delhi' },
  )
  assert.deepEqual(retailerProfile({ first_name: phone }), { name: '', city: '' })
  pass(40, 'Partial profiles and placeholder values')
  contact = { ...saved, id: 'c', phone_number: phone, tags: [] }
  app = build(':memory:', 'data', { ...env, LIVE_SEND: 'false' }, call, () => now)
  await say('100 cement')
  assert.equal(state().name, 'Rao Traders')
  assert.equal(state().city, 'Jaipur')
  contact.custom_fields.city = 'Ajmer'
  delete contact.custom_fields.business_name
  await say('price too high')
  assert.equal(state().city, 'Ajmer')
  assert.equal(state().name, 'Anita Rao')
  assert.equal(contact.custom_fields.business_name, undefined)
  pass(41, 'Refresh profile during the same enquiry without copying personal name into business name')
  contact.custom_fields.business_name = 'Updated Traders'
  contact.custom_fields.city = 'Kota'
  await require('./kipps').connect(call, env).sync(state())
  assert.equal(contact.custom_fields.city, 'Kota')
  assert.equal(contact.custom_fields.business_name, 'Updated Traders')
  pass(42, 'Background sync preserves a newer CMS correction')
  app.db.close()
  const { monitor, classify } = require('./monitor')
  const scope = { ...env, REMINDER_OWNER: 'kipps', QUIET_END: 9, QUIET_START: 20 }
  const chat = {
    phone_number: phone,
    whatsapp_agent_uuid: 'test',
    manual_reply_enabled: false,
    messages: [
      { role: 'user', content: '100 bags of cement', created_at: new Date(now - 240000).toISOString() },
      {
        role: 'assistant',
        reply_type: 'ai',
        created_at: new Date(now - 180000).toISOString(),
        delivery_status: 'read',
      },
    ],
  }
  const profile = { custom_fields: { sales_stage: 'QUOTATION_SENT', whatsapp_consent: true } }
  const reason = (fields = {}, change = {}) =>
    classify({ ...chat, ...change }, { custom_fields: { ...profile.custom_fields, ...fields } }, now, scope, [])
      .reason
  assert.equal(reason(), 'Due for Kipps review')
  assert.equal(reason({ sales_stage: 'ORDER_CONFIRMED' }), 'Closed or opted out')
  assert.equal(reason({ whatsapp_consent: false }), 'No recorded reminder consent')
  assert.equal(reason({}, { manual_reply_enabled: true }), 'Manual chat')
  assert.equal(reason({ followup_count: 2 }), 'Reminder limit reached')
  assert.equal(reason({ reengagement_status: 'OPT_OUT' }), 'Closed or opted out')
  assert.equal(reason({ sales_stage: 'APPROVAL_PENDING' }), 'Awaiting staff')
  pass(43, 'Pending, closed, opted-out, manual, approval and capped conversations')
  const sweep = monitor(
    async (url) => {
      if (url.includes('conversation-by-number'))
        return url.endsWith('page=1')
          ? { next: 'more', results: [chat] }
          : { results: [{ ...chat, phone_number: other }] }
      if (url.includes('?search='))
        return {
          results: [
            url.includes(other.slice(1))
              ? { id: 'other', phone_number: other }
              : { id: 'test', phone_number: phone },
          ],
        }
      return { ...profile, phone_number: url.endsWith('/other/') ? other : phone }
    },
    scope,
    () => now,
    [],
  )
  await sweep.refresh()
  assert.deepEqual(
    sweep.stats().rows.map((r) => r.ending),
    [phone.slice(-4), other.slice(-4)],
  )
  assert.ok(sweep.stats().rows.every((r) => r.reason === 'Due for Kipps review'))
  pass(44, 'All agent conversations across pages, including non-test numbers')
  assert.deepEqual(results.map(([id]) => id).sort((a, b) => a - b), Array.from({ length: 45 }, (_, i) => i + 1))
  fs.writeFileSync(
    'recovery/results.md',
    '# Isolated test run\n\nReal SQLite, CSV and sales engine. In-memory Kipps and Gemini doubles. No WhatsApp traffic.\n\n' +
      results
        .sort((a, b) => a[0] - b[0])
        .map(([n, t]) => n + '. PASS — ' + t)
        .join('\n') +
      '\n',
  )
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
