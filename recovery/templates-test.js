// Every template, in every language, reached through a real conversation. No network.
const assert = require('node:assert/strict')
const path = require('node:path')
const { build } = require('./engine')
const { fields } = require('./kipps')
const { parse } = require('./dialog')
const { templates, mapping } = require('./templates')
const catalog = process.env.MATRIX_FIXTURES || path.join(__dirname, '../data')
const phone = '+12025550187'
const products = [{ product_id: 'P001', product_name: 'Cement' }]
const enquiry = ['100 bags of cement', 'सीमेंट 100 बोरी', '100 cement chahiye']
const flows = {
  RESUME_ENQUIRY: [['cement'], ['सीमेंट'], ['cement chahiye']],
  REMIND: enquiry.map((t) => [t]),
  DISCUSS_PRICE: [[enquiry[0], 'Discuss price'], [enquiry[1], 'भाव पर बात'], [enquiry[2], 'Rate par baat']],
  COUNTER_OFFER: [[enquiry[0], '10% discount'], [enquiry[1], '10% छूट'], [enquiry[2], '10% kam karo']],
  RESUME_ORDER: [[enquiry[0], 'Review order'], [enquiry[1], 'ऑर्डर देखें'], [enquiry[2], 'Order dekhein']],
  CLARIFY_DELIVERY: [[enquiry[0], 'delivery?'], [enquiry[1], 'डिलीवरी'], [enquiry[2], 'delivery kab hai']],
  SCHEDULE_CALLBACK: [[enquiry[0], 'remind me later in 10 minutes'], [enquiry[1], '10 मिनट बाद'], [enquiry[2], '10 minutes baad']],
  RESTOCK_NOTIFICATION: [['390 cement', 'notify me when available'], ['सीमेंट 390 बोरी', 'स्टॉक आने पर बताएं'], ['390 cement chahiye', 'stock aaye to batana']],
  REPLENISH: [[enquiry[0], 'remind me to reorder', 'Confirm order'], [enquiry[1], 'दोबारा याद दिलाना', 'ऑर्डर पक्का'], [enquiry[2], 'dobara yaad dilana', 'order confirm karo']],
}
const base = { REMINDER_OWNER: 'n8n', LIVE_SEND: 'true', KIPPS_QUIET_DISABLED: 'true', SYNC_CMS: 'true',
  FIELD_KEY: 'name', TEST_PHONE: phone, TEST_CONSENT: 'true', AGENT_ID: 'a', MODE: 'demo', REORDER_OPT_IN: 'true',
  QUIET_START: 20, QUIET_END: 9, TEMPLATES: JSON.stringify(mapping()) }
async function journey(messages, { status = 'APPROVED', stock, env = {} } = {}) {
  let now = Date.parse('2026-12-22T05:30:00Z'), latest
  const sent = []
  let contact = { id: 'c', phone_number: phone, first_name: 'Asha', tags: [], custom_fields: { whatsapp_consent: true } }
  const call = async (url, method = 'GET', data) => {
    if (url.includes('/templates/')) return templates.map((t) => ({ name: t.name, status }))
    if (url.includes('conversation-by-number')) return { results: [{ phone_number: phone, profile_name: 'Asha',
      whatsapp_agent_uuid: 'a', manual_reply_enabled: false, messages: [latest] }] }
    if (url.includes('send-template')) return sent.push(data), { message_id: 'm' + sent.length }
    if (url.includes('custom-fields')) return Object.keys(fields({})).map((name) => ({ name }))
    if (url.includes('?search=')) return { results: [contact] }
    if (method === 'PATCH') contact = { ...contact, ...data }
    return structuredClone(contact)
  }
  const app = build(':memory:', catalog, { ...base, ...env }, call, () => now)
  const say = async (text) => {
    now += 1000
    latest = { id: crypto.randomUUID(), role: 'user', content: text, created_at: new Date(now).toISOString() }
    return app.event({ phone, text, event_id: latest.id, timestamp: latest.created_at })
  }
  const wait = async (minutes) => {
    for (let i = 0; i < minutes * 2; i++) (now += 30000), await app.tick()
  }
  // Reduce available stock through a competing sale before asking for a stock alert.
  if (stock != null) app.db.prepare("UPDATE inventory SET stock=? WHERE product='P001'").run(stock)
  for (const text of messages) await say(text)
  return { app, say, wait, sent, state: () => app.active(phone), contact: () => contact }
}
async function main() {
  assert.equal(new Set(templates.map((t) => t.name)).size, 30)
  for (const t of templates) {
    assert.match(t.name, /^[a-z0-9_]+$/)
    assert.ok(t.body.length <= 1024 && t.footer.length <= 60)
    assert.ok(!/^\{\{|\}\}[.?!।]?$/.test(t.body), t.name + ' starts or ends with a variable')
    assert.deepEqual(t.body.match(/\{\{\d+\}\}/g), t.variables.map((_, i) => '{{' + (i + 1) + '}}'), t.name)
    assert.ok(t.buttons.length <= 3)
    for (const b of t.buttons) {
      assert.ok(b.text.length <= 20, b.text)
      assert.equal(parse(b.text, products).intent, b.intent, b.text)
    }
  }
  console.log('PASS 30 templates follow format rules and every button is understood')
  const used = new Set()
  for (const [strategy, languages] of Object.entries(flows))
    for (const [lang, messages] of languages.entries()) {
      const id = strategy + ' ' + lang
      const restock = strategy === 'RESTOCK_NOTIFICATION'
      const j = await journey(messages, { stock: restock ? 200 : null })
      if (restock) {
        await j.wait(3)
        assert.equal(j.sent.length, 0, id)
        await j.app.decision({ action: 'restock', id: 'receipt-00000' + lang, quantity: 300, product: 'P001' })
      }
      await j.wait(strategy === 'SCHEDULE_CALLBACK' ? 11 : strategy === 'REPLENISH' ? 7 : 4)
      const expected = templates.find((t) => t.strategy === strategy && t.lang === lang && t.attempt === 1)
      assert.ok(j.sent.length >= 1, id + ' sent nothing: ' + JSON.stringify({ r: j.state().reason, l: j.state().lang, s: j.state().status }))
      assert.equal(j.sent[0].template_name, expected.name, id)
      assert.equal(Object.keys(j.sent[0].parameters).length, expected.variables.length)
      assert.ok(Object.values(j.sent[0].parameters).every((v) => v && !/[\n\t]|undefined|NaN/.test(v)), id)
      await j.wait(10)
      assert.equal(j.sent.length, 2, id + ' cap')
      const last = templates.find((t) => t.strategy === 'RESUME_ENQUIRY' && t.lang === lang && t.attempt === 2)
      assert.equal(j.sent[1].template_name, last.name, id)
      used.add(j.sent[0].template_name).add(j.sent[1].template_name)
      j.app.db.close()
    }
  assert.equal(used.size, 30)
  console.log('PASS all 30 templates sent from their own conversation, two reminders each, then stopped')
  for (const text of ['stop', 'Reminder band karo', 'संदेश बंद करें', 'message mat bhejo', 'Not interested', 'नहीं चाहिए', 'Nahi chahiye']) {
    const j = await journey([enquiry[0], text])
    await j.wait(10)
    assert.equal(j.sent.length, 0, text)
    assert.equal(j.state().stage, 'LOST', text)
    j.app.db.close()
  }
  console.log('PASS opt-out and refusal in English, Hindi and Hinglish stop every reminder')
  for (const status of ['PENDING', 'REJECTED', null]) {
    const j = await journey([enquiry[0]], { status })
    await j.wait(10)
    assert.equal(j.sent.length, 0)
    assert.equal(j.app.stats().reviews.length, 0)
    j.app.db.close()
  }
  console.log('PASS unapproved templates are never sent')
  const bare = await journey(['quotation'])
  await bare.wait(3)
  assert.equal(bare.sent[0].parameters[2], 'building materials')
  assert.equal(bare.app.stats().reviews.length, 0)
  bare.app.db.close()
  console.log('PASS missing product uses a safe word instead of blocking the reminder')
  const legacy = { REMIND_0_1: { name: 'matrix_quote_en', approved: true, variables: { 1: 'message' } } }
  const j = await journey([enquiry[0]], { env: { TEMPLATES: JSON.stringify(legacy) } })
  await j.wait(3)
  assert.ok(j.sent.length === 1 && !/\n/.test(j.sent[0].parameters[1]))
  j.app.db.close()
  console.log('PASS free-text variable is sent on one line')
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
