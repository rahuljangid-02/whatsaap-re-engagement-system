const policies = require('./policies.json')
const sales = require('../sales/sales')
const day = 86400000
const aliases = {
  P001: ['cement', 'सीमेंट'],
  P002: ['tmt', 'steel', 'सरिया'],
  P003: ['paint', 'पेंट'],
  P004: ['bricks', 'ईंट'],
  P005: ['sand', 'रेत'],
  P006: ['white cement', 'सफेद सीमेंट'],
}
function parse(text, products) {
  let t = text
    .toLowerCase()
    .trim()
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 2406))
  const product = products
    .flatMap((p) =>
      [p.product_name.toLowerCase(), p.product_id.toLowerCase(), ...(aliases[p.product_id] || [])].map((k) => [
        k,
        p,
      ]),
    )
    .sort((a, b) => b[0].length - a[0].length)
    .find(([k]) => t.includes(k))?.[1]
  const discount = t.match(/(\d+(?:\.\d+)?)\s*(?:%|percent|प्रतिशत)/)
  const quantity = t.replace(discount?.[0] || '', '').match(/(?:^|\s)(\d{1,7})(?=\s|$|[?!]|[.,](?:\s|$)|bags?|kg|बोरी)/)?.[1]
  const rules = [
    ['STOP', /\bstop\b|unsubscribe|opt out|no (?:more )?(?:reminders?|follow[- ]?ups?)|(?:do not|don't) (?:remind|message|contact)|मत भेज|message mat|बंद कर|\bband kar/],
    ['DECLINE', /not interested|cancel|decline|don't want|do not confirm|नहीं चाहिए|nahi chahiye/],
    ['HUMAN', /human|wholesaler|manager|मालिक/],
    ['LATER', /later|tomorrow|callback|call me|remind me (?:at|in|after|on)\b|baad|कल|बाद/],
    ['CONFIRM', /^(?:confirm order|i confirm (?:my |the )?order|ऑर्डर पक्का|order confirm karo)[.!]?$/],
    ['ACCEPT', /^(accept|accept offer|accept rate|rate manzoor|दर मंजूर|deal|agreed|manzoor|मंजूर|स्वीकार)[.!]?$/],
    ['CHANGE', /change quantity|modify quantity|मात्रा बदल|quantity bad/],
    ['LOWER', /lower|less than|still high|reject offer|aur kam|और कम/],
    ['PRICE_HIGH', /discuss price|negotiate|over budget|out of (?:my )?budget|budget se|भाव पर बात|(?:rate|bhav|price) par baat/],
    ['DISCOUNT', /discount|%|छूट|kam karo/],
    ['PRICE_HIGH', /too high|expensive|costly|price high|महंगा|महँगा|meh[ae]?nga|mahanga/],
    ['QUOTE_REQUEST', /\b(?:quote|quotation|written price)\b|कोटेशन/],
    ['INFO', /\b(?:details?|information|specifications?|minimum|tell me about)\b/],
    ['DELIVERY', /delivery|डिलीवरी/],
    ['ALTERNATIVES', /alternative|other materials?|दूसरा|dusra/],
    ['PENDING', /how to order|place order|review order|ऑर्डर देख|order dekh|checkout|buy now/],
    ['PRICE', /rate|price|भाव|कीमत/],
  ]
  let intent = rules.find(([, r]) => r.test(t))?.[0] || (product || quantity ? 'ENQUIRY' : 'UNKNOWN')
  if (['QUOTE_REQUEST', 'PRICE', 'ENQUIRY'].includes(intent)) {
    const numbers = t.replace(product?.product_id.toLowerCase() || '', '').match(/\d+/g) || []
    if (numbers.length && (numbers.length !== 1 || !Number(quantity) || /-\s*\d/.test(t)))
      intent = 'INVALID_QUANTITY'
  }
  return {
    intent,
    product,
    qty: Number(quantity) || 0,
    discount: Number(discount?.[1] || 0),
    lang: /[\u0900-\u097f]/.test(t) ? 1 : /chahiye|karo|bhai|hai|kam|mehnga|manzoor/.test(t) ? 2 : undefined,
  }
}
const actions = [
  ['PENDING', 'Review order', 'ऑर्डर देखें', 'Order dekhein'],
  ['PRICE_HIGH', 'Discuss price', 'भाव पर बात', 'Rate par baat'],
  ['CHANGE', 'Change quantity', 'मात्रा बदलें', 'Quantity badlein'],
  ['ALTERNATIVES', 'Other materials', 'दूसरा सामान', 'Dusra material'],
  ['HUMAN', 'Talk to wholesaler', 'मालिक से बात', 'Wholesaler se baat'],
  ['LATER', 'Remind later', 'बाद में', 'Baad mein'],
  ['DECLINE', 'Not interested', 'नहीं चाहिए', 'Nahi chahiye'],
]
function choices(s) {
  const list = actions.map((a, i) => [i + 1, ...a])
  if (s.offer) list[0] = [1, 'ACCEPT', 'Accept rate', 'दर मंजूर', 'Rate manzoor']
  if (!s.quote) list[0] = [1, 'ENQUIRY', 'Resume enquiry', 'पूछताछ जारी रखें', 'Enquiry jari rakhein']
  return list
}
function menu(s) {
  return choices(s)
    .map(([, , ...labels]) => labels[s.lang])
    .join('\n')
}
function interpret(text, products, s, context) {
  const x = parse(text, products),
    t = text.trim(),
    n = Number(t)
  if (/^(hi|hy|hey|hello|namaste|menu|नमस्ते)[!. ]*$/i.test(t)) return { ...x, intent: 'GREETING' }
  if (/^([1-9]|10)$/.test(t)) {
    if (context === 'actions' && s && n <= 7) return { ...x, qty: 0, intent: choices(s)[n - 1][1] }
    if (context === 'native' && n <= 7) return { ...x, qty: 0, intent: actions[n - 1][0] }
    if (context === 'catalog' || (!context && (!s || s.intent === 'GREETING' || s.intent === 'ALTERNATIVES')))
      return { ...x, qty: 0, product: products[n - 1], intent: 'ENQUIRY' }
    if (context === 'billing') return { ...x, intent: 'UNKNOWN', qty: 0 }
  }
  if (
    s?.quote &&
    !x.product &&
    (/^(?:₹|inr|rs\.?)\s*\d+/i.test(t) || (s.reason === 'PRICE_HIGH' && /^\d+(\.\d{1,2})?$/.test(t)))
  ) {
    const target = Number(t.replace(/^(₹|inr|rs\.?)\s*/i, ''))
    const p = products.find((p) => p.product_id === s.pid)
    if (p && target > 0 && target < +p.unit_price)
      return { ...x, intent: 'DISCOUNT', qty: 0, discount: Math.ceil((1 - target / p.unit_price) * 100 - 1e-8) }
    return { ...x, qty: 0, intent: 'UNKNOWN' }
  }
  if (x.intent === 'CHANGE' && x.qty) x.intent = 'ENQUIRY'
  return x
}
function price(p, qty) {
  const policy = policies[p.product_id] || policies.default,
    base = Math.round(p.unit_price * 100)
  const floor = Math.max(
    Math.ceil(100 * (policy.minimum_selling_price || 0)),
    Math.ceil((base * (100 - policy.maximum_discount_percent)) / 100),
  )
  return { base, floor, policy, allowed: qty >= policy.bulk_quantity_threshold && floor < base }
}
function quotationText(s) {
  const q = s.quote
  const expiry = new Date(q.expires).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
  })
  return [
    'Matrix co. | ' + (s.observed ? 'Local estimate' : 'Quotation ' + q.id),
    s.product + ' · ' + q.qty + ' ' + s.unit + ' × INR ' + q.unit / 100 + ' = INR ' + q.total / 100,
    ['Before tax and delivery. Stock is not reserved.', 'कर और डिलीवरी अलग। स्टॉक आरक्षित नहीं है।',
      'Tax aur delivery alag. Stock reserve nahi hai.'][s.lang],
    'Valid until ' + expiry + ' IST',
    ['Reply Confirm Order or Discuss Price.', 'ऑर्डर पक्का या भाव बताएं।', 'Confirm Order ya Discuss Price?'][s.lang],
  ].join('\n')
}
function quote(s, p, stock, now, unit) {
  const result = sales(
    { product: p.product_id, quantity: s.qty },
    [p],
    [{ product_id: p.product_id, available_stock: stock }],
    s.id,
  )
  if (!result.success) {
    s.quote = null
    s.reason = result.status === 'UNVERIFIED' ? null :
      stock < Math.max(s.qty, +p.min_order_qty) ? 'STOCK' : 'INCOMPLETE'
    s.stage = 'QUALIFIED'
    return result.message
  }
  const { base, floor } = price(p, s.qty)
  if (!Number.isSafeInteger(unit) || unit < floor || unit > base) throw Error('price')
  s.quote = {
    id: crypto.randomUUID(),
    product: p.product_id,
    qty: s.qty,
    unit,
    total: s.qty * unit,
    expires: now + day,
    created: now,
  }
  s.stage = s.observed ? 'QUALIFIED' : 'QUOTATION_SENT'
  s.reason = 'QUOTE'
  s.offer = null
  return quotationText(s)
}
function respond(s, x, p, stock, now, ops) {
  const say = (...a) => a[s.lang],
    i = x.intent
  const stop = (stage, status, msg) => {
    s.stage = stage
    s.status = status
    s.reason = null
    return msg
  }
  if (i === 'STOP') {
    s.consent = false
    return stop('LOST', 'OPT_OUT', say('Reminders stopped.', 'संदेश बंद हैं।', 'Reminders band hain.'))
  }
  if (i === 'DECLINE')
    return stop('LOST', 'STOPPED', say('Enquiry closed.', 'पूछताछ बंद।', 'Enquiry band hai.'))
  if (i === 'GREETING') return say('Which product would you like?', 'कौन सा सामान चाहिए?', 'Kya chahiye?')
  if (s.approval)
    return say(
      'Your request is with the wholesaler.',
      'आपका अनुरोध समीक्षा में है।',
      'Request review mein hai.',
    )
  if (i === 'HUMAN') return ops.escalate()
  if (i === 'INVALID_QUANTITY') {
    s.qty = 0
    s.quote = s.offer = s.reason = null
    s.stage = p ? 'QUALIFIED' : 'NEW_LEAD'
    return 'Please give one whole quantity for a single product.'
  }
  if (i === 'CHANGE' || i === 'ALTERNATIVES') {
    s.quote = null
    s.offer = null
    s.qty = 0
    s.stage = 'QUALIFIED'
    s.reason = 'INCOMPLETE'
    if (i === 'ALTERNATIVES') {
      s.product = null
      s.pid = null
      s.unit = null
      s.restock = false
      return say('Which other product?', 'कौन सा दूसरा सामान?', 'Dusra material kaunsa?')
    }
    return say('What is the new quantity?', 'नई मात्रा कितनी है?', 'Nayi quantity kitni hai?')
  }
  if (i === 'LATER') {
    s.reason = 'CALLBACK'
    s.pause = x.callback || null
    return say(
      'Reminders paused until your requested time or next message.',
      'अगले संपर्क तक संदेश रोक दिए।',
      'Agli baat tak reminders band hain.',
    )
  }
  s.pause = null
  if (s.reason === 'CALLBACK') s.reason = s.offer ? 'DISCOUNT' : s.quote ? 'QUOTE' : 'INCOMPLETE'
  if (!p) {
    s.reason = 'INCOMPLETE'
    if (s.qty || i === 'QUOTE_REQUEST') return say('Which material?', 'कौन सा सामान?', 'Kaunsa material?')
    return say(
      'Which material and quantity do you need?',
      'कौन सा सामान और कितनी मात्रा चाहिए?',
      'Kaunsa material aur kitna chahiye?',
    )
  }
  const { policy, base, floor, allowed } = price(p, s.qty)
  if (!Number.isSafeInteger(base) || base <= 0 || !/^\d+(?:\.\d{1,2})?$/.test(p.unit_price) ||
      !p.unit || !Number.isSafeInteger(+p.min_order_qty) || +p.min_order_qty < 1 || !Number.isSafeInteger(stock)) {
    s.quote = s.offer = s.reason = null
    s.stage = 'QUALIFIED'
    return 'Please ask the wholesaler to verify price and stock.'
  }
  if (stock < +p.min_order_qty && (!s.qty || i === 'INFO' || i === 'PRICE')) {
    s.quote = s.offer = s.estimate = null
    s.reason = 'STOCK'
    s.stage = 'QUALIFIED'
    return 'This product is currently unavailable. Would you like another product?'
  }
  if (i === 'INFO' || i === 'PRICE') {
    s.quote = s.offer = null
    s.stage = 'QUALIFIED'
    s.reason = i === 'INFO' ? null : 'PRICE'
    if (s.qty && i === 'PRICE') {
      const preview = sales({ product: p.product_id, quantity: s.qty }, [p],
        [{ product_id: p.product_id, available_stock: stock }])
      if (!preview.success) s.reason = null
      return preview.message
    }
    return p.product_name + ' · List price INR ' + p.unit_price + '/' + p.unit +
      ' · Minimum ' + p.min_order_qty + ' ' + p.unit + '. What quantity would you like?'
  }
  if (!s.qty) {
    s.reason = i === 'PRICE' ? 'PRICE' : 'INCOMPLETE'
    s.stage = 'QUALIFIED'
    return (
      p.product_name +
      ' · INR ' +
      p.unit_price +
      '/' +
      p.unit +
      ' · ' +
      say('What quantity?', 'कितनी मात्रा?', 'Kitna chahiye?')
    )
  }
  if (s.qty > stock || s.qty < +p.min_order_qty) return quote(s, p, stock, now, base)
  if (!s.quote || s.quote.expires <= now || s.quote.unit < floor || s.quote.unit > base) {
    const estimate = quote(s, p, stock, now, base)
    if (!s.quote || !['DISCOUNT', 'PRICE_HIGH', 'LOWER', 'PENDING', 'DELIVERY'].includes(i)) return estimate
  }
  if (i === 'CONFIRM' && !s.offer) return ops.order()
  if (i === 'QUOTE_REQUEST' && !s.offer) {
    s.reason = 'QUOTE'
    return quotationText(s)
  }
  if (s.offer && i === 'ACCEPT') return quote(s, p, stock, now, s.offer)
  if (i === 'PRICE_HIGH' || (i === 'LOWER' && !s.offer)) {
    if (s.offer) return ops.escalate()
    s.stage = 'NEGOTIATING'
    s.reason = 'PRICE_HIGH'
    return say('What price range would work for you?', 'आपका बजट कितना है?', 'Aapka budget kitna hai?')
  }
  if (i === 'DISCOUNT' || i === 'LOWER') {
    s.requested = x.discount
    if (
      !allowed ||
      s.tries >= policy.maximum_negotiation_attempts ||
      (s.offer && (i === 'LOWER' || (s.offer === floor && x.discount > s.offered)))
    )
      return ops.escalate()
    const pct = Math.floor((x.discount || policy.discount_step) / policy.discount_step) * policy.discount_step
    if (!pct) return say('What discount would you like?', 'कितनी छूट चाहिए?', 'Kitna discount chahiye?')
    s.tries++
    s.offer = Math.min(s.offer || s.quote.unit, Math.max(floor, Math.ceil((base * (100 - pct)) / 100)))
    s.offered = +((100 * (base - s.offer)) / base).toFixed(2)
    if (policy.approval_required) return ops.escalate()
    s.stage = 'NEGOTIATING'
    s.reason = 'DISCOUNT'
    s.strategy = pct > s.offered ? 'COUNTER_OFFER' : 'OFFER_DISCOUNT'
    return (
      'INR ' +
      s.offer / 100 +
      '/' +
      p.unit +
      ' · ' +
      say(
        'Reply Accept for a revised quote.',
        'नई दर के लिए मंजूर लिखें।',
        'Naye quote ke liye Accept likhein.',
      )
    )
  }
  if (i === 'DELIVERY') {
    s.reason = 'DELIVERY'
    return s.city
      ? s.city + ' · ' + say('Pickup or delivery?', 'पिकअप या डिलीवरी?', 'Pickup ya delivery?')
      : say('Which delivery location?', 'डिलीवरी कहाँ चाहिए?', 'Delivery kahan chahiye?')
  }
  if (i === 'PENDING' || i === 'ACCEPT') s.reason = 'PENDING'
  return s.offer
    ? 'INR ' + s.offer / 100 + ' · Accept?'
    : 'INR ' +
        s.quote.total / 100 +
        ' · ' +
        say(
          'Confirm Order, change quantity or discuss price?',
          'ऑर्डर पक्का, मात्रा बदलें या भाव बताएं?',
          'Confirm Order, quantity badlein ya price discuss karein?',
        )
}
const copy = {
  PRICE_HIGH: [
    'What target price should we review?',
    'किस भाव पर बात करें?',
    'Kis rate par baat karein?',
    'DISCUSS_PRICE',
  ],
  DISCOUNT: [
    'Continue with the offer or revise quantity?',
    'ऑफ़र रखें या मात्रा बदलें?',
    'Offer rakhein ya quantity badlein?',
    'COUNTER_OFFER',
  ],
  INCOMPLETE: [
    'What quantity and material should I check?',
    'कौन सा सामान और कितना?',
    'Kaunsa material aur kitna?',
    'RESUME_ENQUIRY',
  ],
  PRICE: [
    'What volume should I price?',
    'कितनी मात्रा का भाव चाहिए?',
    'Kitni quantity ka rate chahiye?',
    'RESUME_ENQUIRY',
  ],
  QUOTE: [
    'Review the quote or change quantity?',
    'भाव देखें या मात्रा बदलें?',
    'Quote dekhein ya quantity badlein?',
    'REMIND',
  ],
  PENDING: ['Ready to confirm the order?', 'ऑर्डर पक्का करें?', 'Order confirm karein?', 'RESUME_ORDER'],
  STOCK: [
    'Stock is available again. Check a fresh quote?',
    'स्टॉक आया है। नया भाव देखें?',
    'Stock aa gaya. Naya rate chahiye?',
    'RESTOCK_NOTIFICATION',
  ],
  DELIVERY: ['Where should we deliver?', 'डिलीवरी कहाँ चाहिए?', 'Delivery kahan chahiye?', 'CLARIFY_DELIVERY'],
  CALLBACK: ['Is now a good time to continue?', 'अभी बात करें?', 'Ab baat karein?', 'SCHEDULE_CALLBACK'],
  REPEAT: ['Do you need a refill?', 'फिर से सामान चाहिए?', 'Phir se maal chahiye?', 'REPLENISH'],
}
function draft(s) {
  const row = copy[s.reason]
  let question = row[s.lang]
  if (s.reason === 'INCOMPLETE' && s.product) question = copy.PRICE[s.lang]
  if (s.phase && s.question && !s.count && ['INCOMPLETE','QUOTE','PENDING','PRICE'].includes(s.reason)) question=s.question
  if (s.count)
    question = [
      'Continue, request a callback or close this enquiry?',
      'आगे बढ़ें, कॉल लें या पूछताछ बंद करें?',
      'Aage badhein, callback lein ya enquiry band karein?',
    ][s.lang]
  if (s.details && s.product) {
    const render = require('./journey').copy
    const missing = s.missing?.[0]
    const unit = s.unit?.toLowerCase() || ''
    const suffix = unit==='kg'||s.qty===1?'':unit==='box'?'es':'s'
    const quantity = s.qty && missing!=='quantity'?s.qty+' '+unit+suffix:''
    const product = [s.product, quantity].filter(Boolean).join(' · ')
    if(s.phase==='ESTIMATE')question=render(s,'estimate_followup')
    if(missing==='quantity')question=render(s,'quantity_followup')
    if(['delivery_address','pincode','gstin'].includes(missing))question=render(s,'details_followup')
    return {
      message: render(s,s.count?'followup_last':'followup_first',{product,next_question:question}),
      strategy: s.count?'RESUME_ENQUIRY':row[3],
    }
  }
  // An observed estimate is not a written quotation, so its amount is never sent.
  const estimate = s.observed && s.reason === 'QUOTE'
  const context = [
    s.name || s.greeting,
    s.qty || '',
    s.product,
    s.offer ? 'INR ' + s.offer / 100 + '/' + s.unit : s.quote && !estimate ? 'INR ' + s.quote.total / 100 : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return {
    message: [context, question, menu(s)].filter(Boolean).join('\n'),
    strategy: s.count ? 'RESUME_ENQUIRY' : row[3],
  }
}
module.exports = { parse, price, quote, respond, draft, interpret, menu }
