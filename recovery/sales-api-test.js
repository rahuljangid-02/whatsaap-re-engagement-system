const assert = require('node:assert/strict')
const { build } = require('./engine')
const app = build(':memory:', process.env.MATRIX_FIXTURES || __dirname + '/../data', {}, () => {
  throw Error('external')
})
const request = (billing, quantity = 30) => app.calculateSales({ billing, product: 'Cement', quantity })
const quote = 'QUOTE|Demo Retail|SKIP|Jodhpur|10500'
assert.equal(request(quote).success, false)
assert.equal(request('PREVIEW', 2).review_id, undefined)
const preview = request('PREVIEW')
assert.equal(preview.total_amount, 10500)
const approved = quote + '|' + preview.review_id
assert.equal(request(approved, 40).success, false)
const saved = request(approved)
assert.equal(saved.status, 'GENERATED')
assert.equal(request(approved).quotation_id, saved.quotation_id)
assert.equal(request(approved.replace('Demo', 'Another')).success, false)
assert.equal(app.db.prepare('SELECT COUNT(*) n FROM journeys').get().n, 0)
const { quoteRoute } = require('./sales-api')
const { randomUUID, createHash } = require('node:crypto')
const key = randomUUID()
const digest = createHash('sha256').update(key).digest('hex')
const route = '/webhook/get_price_and_stock'
assert.deepEqual(quoteRoute('POST',route,key,digest),{action:'get_price_and_stock',allowed:true})
assert.equal(quoteRoute('GET',route,key,digest).allowed,false)
assert.equal(quoteRoute('POST',route,undefined,digest).allowed,false)
assert.equal(quoteRoute('POST',route,'incorrect',digest).allowed,false)
assert.equal(quoteRoute('POST',route+'/',key,digest).allowed,false)
const item = { product: 'Cement', quantity: 30, billing: 'SKIP|Jodhpur' }
const fallback = request(item.billing)
assert.equal(fallback.total_amount, 10500)
assert.equal(fallback.review_id, undefined)
assert.equal(fallback.quotation_id, undefined)
assert.match(fallback.message, /personal name/)
assert.equal(request(item.billing, 2).success, false)
const price = app.quoteAction('get_price_and_stock', item)
assert.equal(price.total_amount, 10500)
assert.equal(price.quotation_id, undefined)
assert.equal(app.quoteAction('prepare_quotation', item).success, false)
const draft = app.quoteAction('prepare_quotation', { ...item, billing_name: 'Demo Retail', city: 'Jodhpur' })
assert.equal(draft.status, 'REVIEW_PENDING')
assert.equal(draft.quotation_id, undefined)
const confirm = (confirmation) =>
  app.quoteAction('confirm_quotation', { approval_id: draft.approval_id, confirmation })
assert.equal(confirm('Yes').success, false)
const issued = confirm('Create quote')
assert.equal(issued.status, 'GENERATED')
assert.equal(confirm('Create quote').quotation_id, issued.quotation_id)
assert.throws(() => app.quoteAction('update_status', {}))
const { dispatch } = require('./quote-actions')
const product = {product_id:'fixture', product_name:'Cement', unit:'Bag', min_order_qty:20, unit_price:350}
for (const [rate, available] of [[0,400], ['invalid',400], [350,undefined], [350,29], [350,-1]]) {
  const ctx = { db: app.db, stock: () => available }
  for (const action of ['get_price_and_stock','prepare_quotation']) {
    const result = dispatch(ctx, [{...product,unit_price:rate}], action,
      {...item, billing_name:'Synthetic Retail',city:'Pickup'})
    assert.equal(result.success,false)
    assert.equal(result.total_amount,undefined)
    assert.equal(result.approval_id,undefined)
  }
}
app.db.close()
console.log('PASS preview gate, wrong quantity, saved quote, duplicate, altered billing, no CRM journey')
