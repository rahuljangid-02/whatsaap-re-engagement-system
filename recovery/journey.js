const config = require('./sales-journey.json')
const sales = require('../sales/sales')
const { quote, respond, price } = require('./dialog')
const format = (n) => '₹' + (n / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })
const date = (t) =>
  new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) +
  ' IST'
function render(template, values) {
  return template.replace(/{{(\w+)}}/g, (_, key) => {
    if (values[key] == null) throw Error('Missing template field ' + key)
    return values[key]
  })
}
function copy(s, key, values = {}) {
  const language = config.translations?.[s.lang] || {}
  return render(language[key] || config.questions[key] || config.templates[key], values)
}
const names = ['business_name', 'contact_name']
const labels = {
  company: 'business_name',
  business: 'business_name',
  name: 'contact_name',
  city: 'destination_city',
  address: 'delivery_address',
  pin: 'pincode',
  pincode: 'pincode',
  gstin: 'gstin',
  alternate: 'alternate_number',
}
function update_customer_details(s, text, details = {}, profile = {}, allowFreeText=true) {
  const d = (s.details ||= {})
  const fields = profile?.custom_fields || {}
  const personal = [profile?.first_name, profile?.last_name].filter(Boolean).join(' ')
  const input = Object.create(null)
  for (const [k, v] of Object.entries(details || {}))
    if (typeof v === 'string' && v.trim() && text.toLowerCase().includes(v.trim().toLowerCase()))
      input[k] = v.trim()
  for (const m of text.matchAll(
    /(?:^|[,;\n])\s*(company|business|name|city|address|pin|pincode|gstin|alternate)\s*[:=]\s*([^,;\n]+)/gi,
  ))
    input[labels[m[1].toLowerCase()]] = m[2].trim()
  if (
    !/^(?:hi|hello|price|skip gst|no gst|gst billing|create quote|cancel|change quantity|pickup|delivery|पिकअप|डिलीवरी|व्यक्तिगत|कंपनी)$/i.test(
      text,
    ) &&
    !/^(?:proceed without (?:it|that)|skip (?:it|this)|not provided|unknown|no thanks|later|n\/a|none)[.!]?$/i.test(text) &&
    !/^([Ww]ritten quote|[Rr]etry check|[Tt]eam help|[Cc]ontinue|[Rr]esume|[Mm]y enquiries)$/i.test(text) &&
    allowFreeText && text.toLowerCase()!==s.product?.toLowerCase() &&
    s.missing?.length &&
    !/^(?:.*\b(?:bags?|kg|boxes|quote|quotation)\b.*|[0-9]+)$/i.test(text) &&
    !Object.keys(input).length &&
    !/[:=]|^(yes|no|confirm order|edit|quote|quotation|skip|order|approve|pickup|delivery|business|individual|personal)$/i.test(
      text,
    )
  )
    input[s.missing[0]] = text
  if (/कंपनी/.test(text)) d.billing_type = 'business'
  if (/व्यक्तिगत/.test(text)) d.billing_type = 'individual'
  if (/पिकअप/.test(text)) d.fulfilment = 'pickup'
  if (/डिलीवरी/.test(text)) d.fulfilment = 'delivery'
  if (/\b(business|company)\b/i.test(text)) d.billing_type = 'business'
  if (/\b(individual|personal)\b/i.test(text)) d.billing_type = 'individual'
  if (/\b(delivery|pickup)\b/i.test(text))
    d.fulfilment = text.match(/\b(delivery|pickup)\b/i)[0].toLowerCase()
  if (/\b(gst billing|gstin)\b/i.test(text)) d.gst_requested = true
  if (/^(skip gst|no gst)$/i.test(text)) {
    d.gst_requested = false
    delete d.gstin
  }
  if (!input.business_name)
    input.business_name = text.match(
      /(?:from|company is)\s+([\p{L} .&]+?(?:traders|enterprises|industries|ltd|stores|suppliers))\b/iu,
    )?.[1]
  if (!input.contact_name) input.contact_name = text.match(/(?:my name is|i am|i'm)\s+([\p{L}]+)/iu)?.[1]
  for (const key of names) {
    const v = input[key] || d[key] || fields[key] || (key === 'contact_name' ? personal : '')
    if (
      v &&
      /^[\p{L}][\p{L}\p{M} .&’'()0-9-]{1,79}$/u.test(v) &&
      !/^(unknown|none|null|skip|na|retailer|test name)$/i.test(v)
    )
      d[key] = v
    else if (input[key]) delete d[key]
  }
  if (
    d.fulfilment === 'delivery' &&
    !d.destination_city &&
    fields.city &&
    !input.destination_city &&
    !/^(unknown|skip|na)$/i.test(fields.city)
  )
    d.destination_city = fields.city
  if (!d.billing_type && ['business', 'individual'].includes(fields.billing_type))
    d.billing_type = fields.billing_type
  if (!d.billing_type && d.business_name) d.billing_type = 'business'

  if (/^[\p{L}][\p{L}\p{M} .()-]{1,59}$/u.test(input.destination_city || ''))
    d.destination_city = input.destination_city
  if (/^.{5,180}$/u.test(input.delivery_address || '') && /\p{L}/u.test(input.delivery_address))
    d.delivery_address = input.delivery_address
  const pin =
    input.pincode ||
    text.match(
      /(?:^|pin(?:code)?\s*[:=]?\s*|address[^\n]*?\s)([1-9]\d{5})(?!\s*(?:bags?|kg|pieces?))\b/i,
    )?.[1]
  if (pin && /^[1-9]\d{5}$/.test(pin)) d.pincode = pin
  if (input.pincode && !/^[1-9]\d{5}$/.test(input.pincode)) delete d.pincode
  if (input.destination_city && input.destination_city !== d.destination_city) delete d.destination_city
  if (input.delivery_address && input.delivery_address !== d.delivery_address) delete d.delivery_address
  if (input.gstin) {
    delete d.gstin
    d.gst_requested = true
  }
  if (/^\+?\d{10,15}$/.test(input.alternate_number || '')) d.alternate_number = input.alternate_number
  if (input.notes?.length <= 240) d.notes = input.notes
  if (/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/i.test(input.gstin || '')) {
    d.gstin = input.gstin.toUpperCase()
    d.gst_requested = true
  }
  s.name = d.business_name || d.contact_name || s.name
  return d
}
function missing(d) {
  const gate = config.stages.find((g) => g.status === 'QUOTE_DETAILS')
  const rules = gate.conditional.filter((g) => Object.entries(g.when).every(([k, v]) => d[k] === v))
  return [...gate.required, ...rules.flatMap((g) => g.required)].filter((k) => !d[k])
}
function processTurn(s, x, p, stock, now, ops, body, profile) {
  const text = body.text.trim()
  const normal = () => respond(s, x, p, stock, now, ops)
  if (['STOP', 'DECLINE', 'LATER', 'HUMAN'].includes(x.intent) || s.approval) {
    s.review = null
    s.phase = undefined
    s.missing = []
    s.question = null
    const reply = normal()
    return x.intent === 'STOP' ? copy(s, 'opt_out') : x.intent === 'DECLINE' ? copy(s, 'closed') : reply
  }

  if (x.intent==='ALLOW_REMINDERS' || /^(reminders? yes|yes reminders?|remind me|हाँ रिमाइंडर)$/i.test(text)) {
    if (body.consent !== false && String(profile?.custom_fields?.whatsapp_consent) !== 'false')
      s.consent = true
    if(s.consent)s.remindersDeclined=false
    return (s.consent ? ['Thanks. ', 'धन्यवाद। ', 'Shukriya. '][s.lang] : 'Permission needs verification. ') + (s.phase==='ESTIMATE'?copy(s,'estimate_followup'):s.question || '')
  }
  if (s.manual) return copy(s, 'manual')
  const d = update_customer_details(s, text, body.details, profile, !x.product && !x.qty)
  if (/^change quantity$/i.test(text)) {
    s.qty = 0
    s.reviewRate = s.offer = s.quote = null
  }
  if (/^edit$/i.test(text)) s.offer = null
  const ask = (stage, keys) => {
    s.phase = stage
    s.missing = keys
    s.review = null
    s.stage = p ? 'QUALIFIED' : 'NEW_LEAD'
    s.reason = 'INCOMPLETE'
    s.question = copy(s, keys[0] === 'product' && x.intent === 'GREETING' ? 'welcome' : keys[0], {
      ...d,
      unit: s.unit === 'Kg' ? 'kg' : s.unit === 'Box' ? 'boxes' : s.unit?.toLowerCase() + 's',
      product: s.product,
    })
    if(keys[0]==='quantity' && p && !s.qty){
      s.estimate = null
      const check = sales({ product: p.product_id, quantity: p.min_order_qty }, [p],
        [{ product_id: p.product_id, available_stock: stock }], s.id)
      if (!check.success) return (s.question = check.message)
      const rate='₹'+p.unit_price+'/'+p.unit.toLowerCase()
      const minimum=p.min_order_qty+' '+p.unit.toLowerCase()+(p.unit==='Kg'?'':p.unit==='Box'?'es':'s')
      return [p.product_name, ['Indicative price','अनुमानित भाव','Indicative rate'][s.lang]+' '+rate, ['Minimum order','न्यूनतम ऑर्डर','Minimum order'][s.lang]+' '+minimum].join(' · ')+'\n'+s.question
    }
    return s.question
  }
  s.wantQuote ||= /\b(quote|quotation|written price)\b|कोटेशन/i.test(text) || x.intent === 'QUOTE_REQUEST'
  if (s.phase === 'ESTIMATE' && /^(yes|ha+n?|हाँ)$/i.test(text)) s.wantQuote = true
  if (!p || !s.qty) return ask('COLLECTING_ITEM', p ? ['quantity'] : ['product', 'quantity'])
  const result = sales(
    { product: s.pid, quantity: s.qty },
    [p],
    [{ product_id: s.pid, available_stock: stock }],
    s.id,
  )
  if (!result.success) {
    s.estimate = s.review = s.quote = s.offer = null
    s.phase = 'COLLECTING_ITEM'
    s.missing = ['quantity']
    s.reason = stock < +p.min_order_qty ? 'STOCK' : 'INCOMPLETE'
    return (s.question = result.message)
  }
  s.estimate=result.total_amount
  const policy = price(p, s.qty)
  if (s.reviewRate && (s.reviewRate < policy.floor || s.reviewRate > policy.base)) s.reviewRate = null
  const unit = s.reviewRate || policy.base
  const data = {
    product: s.product,
    quantity: s.qty,
    unit:
      s.unit.toLowerCase() +
      (s.qty === 1 || s.unit.toLowerCase() === 'kg' ? '' : s.unit.toLowerCase() === 'box' ? 'es' : 's'),
    rate: format(unit),
    subtotal: format(unit * s.qty),
  }
  if (!s.wantQuote) {
    s.phase = 'ESTIMATE'
    s.reason = 'PRICE'
    s.missing = []
    s.question = copy(s, 'estimate', data)
    return s.question
  }
  const keys = missing({ ...d, whatsapp_number: s.phone })
  if (keys.length) {
    s.quote = s.offer = null
    return ask('QUOTE_DETAILS', keys)
  }
  s.missing = []
  const billing_name = d.billing_type === 'business' ? d.business_name : d.contact_name
  const fulfilment_summary =
    d.fulfilment === 'pickup' ? 'Pickup' : [d.delivery_address, d.destination_city, d.pincode].join(', ')
  const summary =
    copy(s, 'summary', {
      ...data,
      billing_name,
      masked_number: '••••' + s.phone.slice(-4),
      fulfilment_summary,
    }) + (d.gst_requested ? '\nGSTIN: ••••' + d.gstin.slice(-4) : '')
  const version = JSON.stringify([s.pid, s.qty, d, unit, price(p, s.qty).base])
  if (s.quote && (s.quote.version !== version || now >= s.quote.expires || /^edit$/i.test(text))) {
    s.quote = s.review = s.offer = null
    s.stage = 'QUALIFIED'
  }
  if (s.quote) {
    if (x.intent === 'CONFIRM' && !s.offer && (!s.requireReceipt || s.sentQuote === s.quote.id)) {
      ops.order()
      s.phase = 'ORDER_CONFIRMED'
      return copy(s, 'confirmed', { ...data, billing_name, order_id: s.order })
    }
    if (s.offer && x.intent === 'ACCEPT') {
      s.reviewRate = s.offer
      s.offer = s.quote = s.review = null
      return processTurn(s, { intent: 'REVIEW' }, p, stock, now, ops, { text: 'review' }, profile)
    }
    if (['DISCOUNT', 'LOWER', 'PRICE_HIGH', 'HUMAN'].includes(x.intent)) {
      const msg = normal()
      s.phase = s.stage
      return msg
    }
    if (/^order$/i.test(text) && (!s.requireReceipt || s.sentQuote === s.quote.id)) {
      s.phase = 'ORDER_PENDING'
      s.reason = 'PENDING'
      return (s.question = copy(s, 'order_request', { quote_id: s.quote.id }))
    }
    return s.quote.document
  }
  s.stage = 'QUALIFIED'
  s.reason = 'INCOMPLETE'
  if (s.review === version && /^(create quote|approve|बनाएं)$/i.test(text)) {
    quote(s, p, stock, now, unit)
    const q = s.quote
    q.version = version
    q.document = copy(s, 'quotation', {
      summary,
      quote_id: q.id,
      issued_ist: date(now),
      expiry_ist: date(q.expires),
    })
    s.phase = 'QUOTE_SAVED'
    s.stage = 'QUALIFIED'
    s.review = null
    s.question = copy(s, 'order_request', { quote_id: q.id })
    return q.document
  }
  if (/^edit$/i.test(text)) {
    s.review = null
    s.phase = 'QUOTE_DETAILS'
    return (s.question = copy(s, 'edit'))
  }
  s.review = version
  s.phase = 'REVIEW_PENDING'
  s.question = copy(s, 'review_question')
  return copy(s, 'review', { summary })
}
module.exports = { processTurn, copy, collect: update_customer_details, update_customer_details, missing }
