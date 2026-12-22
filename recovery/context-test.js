const { build } = require('./engine')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'matrix-history-'))
let now = Date.parse('2026-12-21T19:20:00Z')
const open = () =>
  build(
    path.join(dir, 'test.sqlite'),
    process.env.MATRIX_FIXTURES || path.resolve(__dirname, '../data'),
    { MODE: 'demo', STAGED_SALES: 'true', QUIET_END: 0, QUIET_START: 24 },
    () => {
      throw Error('external')
    },
    () => now,
  )
let app = open()
const phone = '+12025550154'
async function send(text, who = phone) {
  now += 1000
  const r = await app.event({
    text,
    phone: who,
    event_id: String(now),
    timestamp: new Date(now).toISOString(),
  })
  assert.doesNotMatch(r.message || '', /Reply [1-9]|1\. (Resume|Cement)/i)
  return r
}
async function test() {
  const { classify } = require('./monitor')
  const blocked = classify(
    { phone_number: phone, manual_reply_enabled: false, messages: [] },
    { custom_fields: { sales_stage: 'LOST', reengagement_status: 'STOPPED' } },
    now,
    {},
    [],
  )
  assert.deepEqual(blocked.blockers, ['LOST', 'STOPPED', 'No recorded reminder consent'])
  const flow = require('../sales/product-picker.flow.json')
  const choices = flow.screens[0].layout.children[0].children[1]
  assert.deepEqual(
    choices['data-source'],
    app.stats().catalog.map((p) => ({ id: p.id, title: p.product })),
  )
  const picker = '+12025550156'
  const form = await send(JSON.stringify({ materials: ['P006', 'P001', 'P009', 'P001'] }), picker)
  assert.equal(app.active(picker).product, 'White Cement')
  assert.deepEqual(form.otherItems.sort(), ['Cement', 'PVC Pipe'])
  assert.equal(form.missing[0], 'quantity')
  await assert.rejects(send('{"materials":["P001","INVALID"]}', picker), /unknown material/)
  assert.equal(app.active(picker).product, 'White Cement')
  const testBuyer='+12025550162'
  const estimate=await send('30 bags cement',testBuyer)
  assert.ok(estimate.permissionRequested)
  assert.equal(estimate.next,null)
  const denied=await send('No',testBuyer)
  assert.equal(denied.conversationClosed,false)
  assert.equal(denied.next,null)
  assert.equal((await send('Written quote',testBuyer)).missing[0],'billing_type')
  const repeat='+12025550163'
  await send('30 bags Cement',repeat)
  assert.ok((await send('Haan',repeat)).next)
  const changed=await send('40 bags Cement',repeat)
  assert.ok(changed.next && !changed.permissionRequested)
  const langPhone='+12025550159'
  await send('100 bags Cement',langPhone)
  const pipe=await send('PVC pipes chaiye mujhe',langPhone)
  assert.match(pipe.message,/₹220.*10 pieces/)
  assert.match(pipe.message,/kitne/i)
  const english=await send("What's about my last order?",langPhone)
  assert.match(english.message,/No confirmed order/)
  assert.doesNotMatch(english.message,/chahiye|nahi|kaunsa/i)
  const again=await send('Cement ki quotation bhejdo',langPhone)
  assert.match(again.message,/100 bags/)
  assert.equal(again.question,'CONFIRM_QUANTITY')
  assert.equal((await send('Haan',langPhone)).missing[0],'billing_type')
  assert.equal((await send('Personal',langPhone)).missing[0],'fulfilment')
  const another = '+12025550158'
  await send('2', another)
  assert.equal((await send('River Sand', another)).missing[0], 'quantity')
  await send('20 bags Cement and 25 pieces PVC Pipe', another)
  assert.equal(app.active(another).qty, 20)
  await send('PVC Pipe', another)
  assert.equal(app.active(another).qty, 25)
  await send('My enquiries', another)
  assert.equal((await send('All', another)).otherItems.length, 2)
  const steel = await send('1000 kg TMT Steel')
  const draft = require('./dialog').draft(app.active(phone)).message
  assert.match(draft, /TMT Steel · 1000 kg\nWould you like a written quotation\?/)
  assert.equal(draft.match(/\?/g).length, 1)
  assert.equal(steel.phase, 'ESTIMATE')
  assert.ok((await send('Hyy')).message.includes('1000'))
  const pvc = await send('Pvc pipes chaiye mujhe')
  assert.equal(pvc.missing[0], 'quantity')
  assert.equal((await send('Bhejdo quotation')).missing[0], 'quantity')
  assert.equal(app.active(phone).qty, 0)
  await send('100 bags Cement quote')
  await send('Individual')
  await send('Pickup')
  await send('Rahul Jangid')
  const past = await send("What's about my last order")
  assert.match(past.message, /No confirmed order|confirmed order nahi/i)
  assert.deepEqual(past.choices.sort(), ['Cement', 'PVC Pipe', 'TMT Steel'])
  assert.equal((await send('2')).question, 'SELECT_PRODUCT')
  assert.equal((await send('Yes')).question, 'SELECT_PRODUCT')
  assert.equal((await send('Provide me quotation')).question, 'SELECT_PRODUCT')
  assert.equal((await send('TMT Steel')).enquiry_id, steel.enquiry_id)
  assert.equal(app.active(phone).qty, 1000)
  assert.equal((await send('PVC Pipe')).enquiry_id, pvc.enquiry_id)
  assert.equal((await send('12 pieces')).phase, 'QUOTE_DETAILS')
  const saved = await send('Cement')
  assert.equal(saved.phase, 'REVIEW_PENDING')
  app.db.exec(
    "CREATE TRIGGER demo_error BEFORE INSERT ON quotes BEGIN SELECT RAISE(ABORT,'test failure'); END",
  )
  const fail = await send('Create quote')
  assert.equal(fail.phase, 'QUOTATION_FAILED')
  assert.ok(!fail.quotation_id)
  app.db.exec('DROP TRIGGER demo_error')
  app.db.close()
  app = open()
  assert.match((await send('Hy')).message, /not saved|save nahi/i)
  const close = await send('No')
  assert.equal(close.conversationClosed, true)
  assert.equal(close.phase, 'QUOTATION_FAILED')
  assert.notEqual(close.stage, 'LOST')
  assert.equal(close.next, null)
  assert.equal((await send('Retry check')).phase, 'REVIEW_PENDING')
  const q = await send('Create quote')
  assert.equal(q.amount, 35000)
  assert.equal((await send('Retry check')).quotation_id, q.quotation_id)
  assert.equal(app.db.prepare('select count(*) n from quotes').get().n, 1)
  assert.ok((await send('Confirm order')).order_id)
  const overview = await send('last order')
  assert.match(overview.message, /Confirmed order/)
  assert.ok(overview.choices.includes('PVC Pipe'))
  const other = '+12025550155'
  assert.doesNotMatch((await send('last order', other)).message, /Cement|PVC Pipe|Rahul/)
  const first = await send('Cement and PVC Pipe and TMT Steel', other)
  assert.equal(first.missing[0], 'quantity')
  assert.deepEqual(first.otherItems.sort(), ['PVC Pipe', 'TMT Steel'])
  await send('30 bags', other)
  await send('PVC Pipe', other)
  assert.equal(app.active(other).qty, 0)
  await send('25 pieces', other)
  assert.equal((await send('Cement', other)).enquiry_id, first.enquiry_id)
  assert.equal(app.active(other).qty, 30)
  assert.ok((await send('Reminders yes', other)).next)
  assert.equal((await send('call me tomorrow at 3 pm', other)).next, null)
  assert.equal(app.stats().callbacks.length, 1)
  await send('cancel callback', other)
  assert.equal(app.stats().callbacks.length, 0)
  const muted = await send('No reminders', other)
  assert.notEqual(muted.status, 'OPT_OUT')
  assert.equal(muted.next, null)
  assert.equal((await send('Cement', other)).next, null)
  assert.equal(app.active(other).qty, 30)
  await send('STOP', other)
  assert.equal((await send('Hi', other)).status, 'OPT_OUT')
  console.log(
    'PASS independent enquiries, restart, status, short replies, failed write, safe retry, multi-select, callback and opt-out',
  )
}
test()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => app.db.close())
