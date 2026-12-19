const { fields, connect } = require('./kipps')
const fs = require('node:fs')
module.exports = async (call) => {
  const url = '/api/v1/contacts/custom-fields/'
  const defs = await call(url)
  const added = [],
    errors = []
  const stage = defs.find((d) => d.name === 'sales_stage')
  const options = [...new Set([...stage.options, 'NEGOTIATING', 'APPROVAL_PENDING'])]
  if (options.length > stage.options.length) await call(url + stage.id + '/', 'PATCH', { options })
  for (const name of Object.keys(fields({}))) {
    if (defs.some((d) => d.name === name)) continue
    const type = require('./mapping.json')[name]
    const options =
      name === 'preferred_language'
        ? ['English', 'Hindi', 'Hinglish']
        : name === 'customer_priority'
          ? ['High', 'Medium', 'Low']
          : undefined
    try {
      await call(url, 'POST', { name, type, options })
      added.push(name)
    } catch (e) {
      errors.push([name, e.message])
      break
    }
  }
  const after = await call(url)
  fs.writeFileSync('/store/fields.json', JSON.stringify(after, null, 2))
  const result = {
    added,
    errors,
    total: after.length,
    options: after.find((d) => d.name === 'sales_stage').options,
  }
  const phone = '+12025550187'
  const cms = connect(call, { TEST_PHONE: phone, FIELD_KEY: 'name' })
  const c = await cms.lookup(phone)
  if (
    !c ||
    !/^Matrix isolated [a-f0-9]{8}$/.test(c.first_name) ||
    c.custom_fields.business_name !== c.first_name
  )
    return result
  const now = Date.now()
  const s = {
    phone,
    name: c.first_name,
    city: 'Test',
    id: 'SYNTHETIC-TEST',
    product: 'Cement',
    qty: 100,
    stage: 'QUOTATION_SENT',
    priority: 'High',
    activity: now,
    inbound: now,
    due: now + 120000,
    count: 0,
    message: 'Synthetic 100 bags',
    intent: 'ENQUIRY',
    consent: false,
    status: 'STOPPED',
    tries: 0,
    quote: { id: 'TEST-QUOTE', total: 3500000 },
  }
  Object.assign(s, {
    lang: 2,
    unit: 'Bag',
    restock: false,
    reorder: false,
    profile: { score: 55, sensitivity: 'Asked about price' },
    drop: 'QUOTE',
    abandoned: now,
  })
  Object.assign(s.quote, { unit: 35000, expires: now + 86400000 })
  try {
    result.sync = await cms.sync(s)
    s.stage = 'NEGOTIATING'
    s.tries = 1
    s.reason = 'DISCOUNT'
    s.requested = 10
    s.offered = 5
    s.offer = 33250
    s.due = null
    result.second = await cms.sync(s)
  } catch (e) {
    result.syncError = e.message
    result.invalid = Object.keys(e.body || {})
  }
  const check = await cms.lookup(phone)
  result.state = check.custom_fields.sales_stage
  result.mismatch = Object.entries(fields(s))
    .filter(([k, v]) => v !== undefined && String(check.custom_fields[k] ?? '') !== String(v))
    .map(([k]) => k)
  return result
}
