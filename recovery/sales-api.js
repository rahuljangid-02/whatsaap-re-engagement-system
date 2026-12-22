const { createHash, timingSafeEqual, randomUUID } = require('node:crypto')
const sales = require('../sales/sales')
const digest = (value) => createHash('sha256').update(value).digest()
function authorized(header, hash) {
  return (
    typeof header === 'string' &&
    /^[a-f0-9]{64}$/.test(hash || '') &&
    timingSafeEqual(digest(header), Buffer.from(hash, 'hex'))
  )
}
// The legacy AI function has no verified sender. Never touch CRM, orders or reminders here.
function calculate({ db, stock }, products, body, now = Date.now()) {
  const stop = () => ({
    success: false,
    status: 'REVIEW_REQUIRED',
    message: 'Please check the current price and review the details before creating a quotation.',
  })
  const billing = String(body.billing || '').trim()
  // Older Kipps prompts sometimes send a GST choice and city before a review.
  // Only return a verified estimate. No approval token or customer mutation.
  if (!billing || /^SKIP\|[^|]+$/i.test(billing)) {
    const estimate = calculate({ db, stock }, products, {
      product: body.product, quantity: body.quantity, billing: 'PREVIEW'
    }, now)
    delete estimate.review_id
    if (estimate.success) estimate.message += '\nShould I prepare the quotation in your personal name or a company name?'
    return estimate
  }
  if (billing !== 'PREVIEW' && !/^QUOTE\|/.test(billing)) return stop()
  db.exec(
    'CREATE TABLE IF NOT EXISTS sales_reviews(token TEXT PRIMARY KEY, product TEXT, qty INTEGER, amount REAL, expires INTEGER, fingerprint TEXT, result TEXT)',
  )
  db.prepare('DELETE FROM sales_reviews WHERE expires<=? AND result IS NULL').run(now)
  const inventory = products.map((p) => ({ product_id: p.product_id, available_stock: stock(p.product_id) }))
  const run = (b) =>
    sales({ ...body, billing: b }, products, inventory, randomUUID().slice(0, 12), new Date(now))
  if (billing === 'PREVIEW') {
    const r = run(billing)
    if (!r.success) return r
    const review_id = randomUUID()
    db.prepare('INSERT INTO sales_reviews VALUES(?,?,?,?,?,NULL,NULL)').run(
      review_id,
      r.product_id,
      r.quantity,
      r.total_amount,
      now + 900000,
    )
    return { ...r, review_id, message: r.message.split(' Would you like')[0] }
  }
  const parts = billing.split('|')
  if (parts.length !== 6) return stop()
  const token = parts.pop()
  const row = db.prepare('SELECT * FROM sales_reviews WHERE token=?').get(token)
  if (!row) return stop()
  const fingerprint = digest(JSON.stringify([body.product, Number(body.quantity), billing])).toString('hex')
  if (row.result) {
    const result = JSON.parse(row.result)
    return row.fingerprint === fingerprint && now < Date.parse(result.valid_until) ? result : stop()
  }
  const r = run(parts.join('|'))
  if (!r.success) return r
  if (
    r.status !== 'GENERATED' ||
    r.product_id !== row.product ||
    r.quantity !== row.qty ||
    r.total_amount !== row.amount
  )
    return stop()
  const result = { ...r, document: r.message }
  delete result.gstin
  db.exec('BEGIN IMMEDIATE')
  try {
    if (
      !db
        .prepare('UPDATE sales_reviews SET fingerprint=?,result=? WHERE token=? AND result IS NULL')
        .run(fingerprint, JSON.stringify(result), token).changes
    )
      throw Error('review')
    const saved = JSON.parse(db.prepare('SELECT result FROM sales_reviews WHERE token=?').get(token).result)
    db.exec('COMMIT')
    return saved
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
function quoteRoute(method, url, secret, hash) {
  const action = /^\/webhook\/(get_price_and_stock|prepare_quotation|confirm_quotation)$/.exec(url)?.[1]
  const allowed = method === 'POST' && Boolean(action || url === '/webhook/sales') && authorized(secret, hash)
  return { action, allowed }
}
module.exports = { authorized, calculate, quoteRoute }
