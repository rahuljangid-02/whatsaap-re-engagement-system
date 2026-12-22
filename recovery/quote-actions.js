const { randomUUID } = require('node:crypto')
const { calculate } = require('./sales-api')
const invalid = (message) => ({ success: false, status: 'REVIEW_REQUIRED', message })
function get_price_and_stock(ctx, products, { product, quantity }, now) {
  const r = calculate(ctx, products, { product, quantity, billing: 'PREVIEW' }, now)
  delete r.review_id
  return r
}
function prepare_quotation(ctx, products, body, now) {
  const { product, quantity, billing_name, city, gstin } = body
  const fields = [billing_name, city, gstin || 'SKIP']
  if (
    fields.some(
      (v) =>
        typeof v !== 'string' ||
        !v.trim() ||
        /[|\r\n]/.test(v) ||
        /^(unknown|null|none|n\/a)$/i.test(v.trim()),
    )
  )
    return invalid('Please provide the billing name and city or Pickup.')
  const estimate = calculate(ctx, products, { product, quantity, billing: 'PREVIEW' }, now)
  if (!estimate.success) return estimate
  const [name, place, tax] = fields.map((v) => v.trim())
  if (
    !/^[\p{L}\p{M}][\p{L}\p{M} .&’'()0-9-]{1,79}$/u.test(name) ||
    !/^\p{L}[\p{L}\p{M} .()-]{1,59}$/u.test(place)
  )
    return invalid('Please check the billing name and city.')
  if (tax !== 'SKIP' && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/.test(tax.toUpperCase()))
    return invalid('Check the GSTIN or skip GST billing.')
  const billing = ['QUOTE', name, tax, place, estimate.total_amount, estimate.review_id].join('|')
  const approval_id = randomUUID()
  ctx.db
    .prepare('INSERT INTO quote_drafts VALUES (?,?,?,?)')
    .run(approval_id, JSON.stringify({ product, quantity, billing }), now + 900000, null)
  return {
    success: true,
    status: 'REVIEW_PENDING',
    approval_id,
    message: [
      estimate.message,
      name + ' · ' + place,
      tax === 'SKIP' ? '' : 'GSTIN ending ' + tax.slice(-4),
      'Create quote · Edit · Cancel',
    ]
      .filter(Boolean)
      .join('\n'),
  }
}
function confirm_quotation(ctx, products, { approval_id, confirmation }, now) {
  if (typeof approval_id !== 'string' || !/^create quote$/i.test(String(confirmation).trim()))
    return invalid('Review the details and reply Create quote to approve.')
  const row = ctx.db.prepare('SELECT * FROM quote_drafts WHERE id=?').get(approval_id)
  if (!row || row.expires <= now) return invalid('Please request a fresh quotation review.')
  if (row.saved) return JSON.parse(row.saved)
  const result = calculate(ctx, products, JSON.parse(row.payload), now)
  if (result.success)
    ctx.db
      .prepare("UPDATE quote_drafts SET saved=?,payload='{}' WHERE id=?")
      .run(JSON.stringify(result), approval_id)
  return result
}
const actions = { get_price_and_stock, prepare_quotation, confirm_quotation }
function dispatch(ctx, products, action, body, now = Date.now()) {
  if (!Object.hasOwn(actions, action)) throw Error('unknown action')
  ctx.db.exec(
    'CREATE TABLE IF NOT EXISTS quote_drafts(id TEXT PRIMARY KEY,payload TEXT,expires INTEGER,saved TEXT)',
  )
  ctx.db.prepare('DELETE FROM quote_drafts WHERE expires<=?').run(now)
  return actions[action](ctx, products, body, now)
}
module.exports = { dispatch }
