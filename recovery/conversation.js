// One foreground enquiry per sender. Other items stay resumable without running competing timers.
const { parse } = require('./dialog')
const { callback } = require('./growth')
const greeting = /^(?:hi+|hy+|hey+|hello|namaste|नमस्ते|हाय)[!. ]*$/i
const statusQuery =
  /\b(?:previous|last|recent|pending|status|history|my orders?|my enquiries|other enquiries|pichl[ai]|purana)\b|पिछल|पुराना/i
const yes = /^(?:yes|ok(?:ay|ie+)?|sure|ha+n?|ji|हाँ|हां)[.! ]*$/i
const no = /^(?:no|nope|no thanks|nothing else|that's all|nahi|नहीं)[.! ]*$/i
const open = (s) => s.pid && !s.order && s.stage !== 'LOST' && !s.observed && !s.takeover && !s.approval
const say = (s, en, hi, hing) => [en, hi, hing][s?.lang] || en
function describe(s, now) {
  const item = [s.product, s.qty && s.missing?.[0] !== 'quantity' ? s.qty + ' ' + s.unit : '']
    .filter(Boolean)
    .join(' · ')
  if (s.order)
    return item + ' · ' + say(s, 'Confirmed order', 'पक्का ऑर्डर', 'Confirmed order') + ' ' + s.order
  if (s.phase === 'QUOTATION_FAILED')
    return item + (s.estimate?' · ₹'+s.estimate.toLocaleString('en-IN')+' · ':' · ') + say(s, 'Quote not saved', 'कोटेशन सेव नहीं हुआ', 'Quote save nahi hua')
  if (s.quote)
    return (
      item +
      ' · ₹' +
      (s.quote.total / 100).toLocaleString('en-IN') +
      ' · ' +
      (now >= s.quote.expires
        ? 'Expired'
        : s.sentQuote === s.quote.id
          ? 'Quotation sent'
          : 'Quotation saved') +
      ' ' +
      s.quote.id
    )
  if (s.wantQuote && s.missing?.includes('quantity'))return item+' · '+say(s,'Quotation requested · Quantity needed','कोटेशन चाहिए · मात्रा बाकी','Quotation requested · Quantity chahiye')
  if (s.missing?.includes('quantity'))
    return item + ' · ' + say(s, 'Quantity needed', 'मात्रा चाहिए', 'Quantity chahiye')
  return (
    item +
    ' · ' +
    (s.phase === 'REVIEW_PENDING'
      ? say(s, 'Review pending', 'समीक्षा बाकी', 'Review baaki')
      : s.estimate
        ? '₹' + s.estimate.toLocaleString('en-IN') + ' estimate'
        : 'Enquiry')
  )
}
function choices(s, products) {
  if (s.status === 'OPT_OUT' || s.approval || s.manual || s.takeover) return []
  if (s.confirmQty) return ['Yes','Change quantity']
  if (s.voice) return ['Cancel callback']
  if (s.selecting) return s.selecting
  if (s.conversationClosed || s.order || s.stage === 'LOST') return ['My enquiries', 'New enquiry']
  if (s.phase === 'QUOTATION_FAILED') return ['Retry check', 'Edit', 'Team help']
  if (s.missing?.length)
    return (
      {
        product: products.map((p) => p.product_name),
        billing_type: ['Business', 'Individual'],
        fulfilment: ['Delivery', 'Pickup'],
        gstin: ['Skip GST'],
      }[s.missing[0]] || []
    )
  if (s.offer) return ['Accept', 'Discuss price', 'Team help']
  if (s.phase === 'REVIEW_PENDING') return ['Create quote', 'Edit', 'Cancel']
  if (s.phase === 'ESTIMATE') return ['Written quote', 'Change quantity']
  if (s.phase === 'ORDER_PENDING') return ['Confirm order', 'Edit', 'Cancel']
  if (s.quote) return ['Order', 'Discuss price', 'Edit']
  return []
}
function read(all, phone) {
  const records = all(
    "SELECT state FROM journeys WHERE phone=? ORDER BY active DESC,json_extract(state,'$.activity') DESC",
    phone,
  ).map((r) => JSON.parse(r.state))
  const recent = all(
    "SELECT e.data FROM events e JOIN journeys j ON j.id=e.journey WHERE j.phone=? AND e.kind='INBOUND' ORDER BY e.at DESC,e.rowid DESC LIMIT 6",
    phone,
  ).map((r) => JSON.parse(r.data))
  const orders = all(
    'SELECT j.state FROM orders o JOIN journeys j ON j.id=o.journey WHERE j.phone=? ORDER BY o.at DESC LIMIT 3',
    phone,
  ).map((r) => JSON.parse(r.state))
  return { items: records.filter(open), recent, orders }
}
// Only interpret catalog IDs from the verified, unmodified form reply.
function materialText(text, products) {
  if (!text.startsWith('{')) return text
  let response
  try {
    response = JSON.parse(text)
  } catch {
    throw Error('invalid product selection')
  }
  const ids = response?.materials
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > products.length ||
    Object.keys(response).some((key) => !['materials', 'flow_token'].includes(key))
  ) {
    throw Error('invalid product selection')
  }
  return [...new Set(ids)]
    .map((id) => {
      const product = products.find((p) => p.product_id === id)
      if (!product) throw Error('unknown material')
      return product.product_name
    })
    .join(', ')
}
function selections(text, products) {
  const pieces = text.split(/\s*(?:,|;|\+|&|\band\b|\baur\b|और|\n)\s*/i)
  const found = new Map()
  for (const part of pieces) {
    const { product, qty, intent } = parse(part, products)
    if (product) found.set(product.product_id, { product, qty: intent === 'INVALID_QUANTITY' ? 0 : qty })
  }
  return [...found.values()]
}
// A first webhook may arrive part-way through a provider conversation.
// Recover only buyer-supplied catalog mentions. Never replay writes, orders or consent.
function mentions(history, products, fields, now) {
  if (
    fields.order_id ||
    ['LOST', 'ORDER_CONFIRMED', 'APPROVAL_PENDING'].includes(fields.sales_stage) ||
    ['STOPPED', 'OPT_OUT', 'RECOVERED'].includes(fields.reengagement_status)
  )
    return []
  const found = new Map()
  for (const message of history.slice(-30).reverse()) {
    if (message.manual || now - message.at > 86400000) break
    if (!message.text) continue
    const { intent } = parse(message.text, products)
    if (['STOP', 'DECLINE', 'HUMAN', 'CONFIRM'].includes(intent)) break
    if (
      statusQuery.test(message.text) ||
      /^(?:name|address|company|city|pin|gstin)\s*[:=]/i.test(message.text)
    )
      continue
    for (const { product: p, qty } of selections(message.text, products)) {
      const explicit =
        qty && new RegExp('\\b' + qty + '\\s*' + p.unit + '(?:s|es)?\\b', 'i').test(message.text)
      if (!found.has(p.product_id))
        found.set(p.product_id, {
          pid: p.product_id,
          product: p.product_name,
          qty: explicit ? qty : 0,
          unit: p.unit,
        })
    }
  }
  return [...found.values()]
}
function plan(mem, s, x, text, products, now) {
  const { items, orders, recent } = mem
  const list = items.map((t) => t.product)
  const ask = say(
    s,
    'Which material should we continue with?',
    'कौन सा सामान चुनेंगे?',
    'Kaunsa material continue karein?',
  )
  const pick = (names = list) => {
    const options=names.length===2 && items.length===2 && list.every(name=>names.includes(name)) ? [...names,'Both'] : names
    return {reply:ask+' '+options.join(' · '),selecting:options}
  }
  if (['STOP', 'DECLINE', 'HUMAN'].includes(x.intent) || s?.approval || s?.takeover) return {}
  if (x.intent === 'NO_REMINDERS')
    return {
      reply: say(
        s,
        'Reminders are off. Your enquiry is still available.',
        'रिमाइंडर बंद हैं। आपकी पूछताछ सुरक्षित है।',
        'Reminders band hain. Aapki enquiry saved hai.',
      ),
      keepReview: true,
    }
  if (/^(?:call me|request (?:a )?call(?:back)?|voice callback|phone karo|कॉल करें)(?:\s.*)?$/i.test(text)) {
    const when = /\d/.test(text) && callback(text, now)
    return {
      voice: when || 'ASK',
      reply: when
        ? 'Callback request recorded for staff review. No call is confirmed.'
        : 'What time should the team call you? Please include AM or PM, India time.',
    }
  }
  if (s?.voice === 'ASK' && callback(text, now) && /\d/.test(text))
    return {
      voice: callback(text, now),
      reply: 'Callback request recorded for staff review. No call is confirmed.',
    }
  if (/^cancel (?:my )?call(?:back)?$/i.test(text))
    return {
      voice: null,
      reply: s?.voiceDispatch
        ? 'A callback was already submitted for review. Please contact the team to check cancellation.'
        : 'No pending callback remains here.',
    }
  if (x.intent === 'LATER' || /^(?:reminders? yes|yes reminders?|remind me|हाँ रिमाइंडर)$/i.test(text))
    return {}
  if (/^remind later$/i.test(text)) {
    x.intent = 'LATER'
    return {}
  }
  if (no.test(text)) {
    return {
      closed: true,
      reply: say(
        s,
        'Your enquiries are unchanged. Message us anytime to continue. Thank you for contacting Matrix Co.!',
        'ठीक है, आपकी पिछली पूछताछ में कोई बदलाव नहीं किया।',
        'Theek hai, aapki enquiry unchanged hai. Jab bhi continue karna ho, message kar dijiye. Thank you for contacting Matrix Co.!',
      ),
    }
  }
  if (/^(?:new enquiry|browse|menu|catalogue?|products|other materials)$/i.test(text))
    return {
      reply:
        say(s, 'Choose one or more materials.', 'एक या अधिक सामान चुनें।', 'Ek ya zyada material chunein.') +
        ' ' +
        products.map((p) => p.product_name).join(' · '),
      selecting: products.map((p) => p.product_name),
    }
  const hints = mem.hints || []
  if (hints.length && !items.length && !orders.length) {
    const names = hints.map((h) => h.product)
    const previous = hints.map((h) => h.product + (h.qty ? ' · ' + h.qty + ' ' + h.unit : '')).join(' / ')
    if (
      greeting.test(text) ||
      statusQuery.test(text) ||
      (!x.product && x.intent === 'QUOTE_REQUEST' && hints.length > 1)
    ) {
      return {
        reply: [
          say(s, 'Previously discussed', 'पहले की बातचीत', 'Pehle ki enquiry') + ' · ' + previous,
          say(
            s,
            'No confirmed order found here.',
            'यहाँ कोई पक्का ऑर्डर नहीं मिला।',
            'Yahan koi confirmed order nahi mila.',
          ),
          ask,
        ].join('\n'),
        selecting: names,
      }
    }
    const chosen = x.product
      ? hints.find((h) => h.pid === x.product.product_id)
      : hints.length === 1 && (/^(?:continue|resume)$/i.test(text) || x.intent === 'QUOTE_REQUEST')
        ? hints[0]
        : null
    if (chosen && !/\b(?:new|different|another)\b/i.test(text)) {
      x.product = products.find((p) => p.product_id === chosen.pid)
      if (!x.qty && !/\d/.test(text)) x.qty = chosen.qty
      if (x.intent === 'UNKNOWN') x.intent = 'ENQUIRY'
    }
  }
  if (statusQuery.test(text) && !/\bsame as last\b/i.test(text)) {
    const lines = orders.length
      ? orders.map((o) => describe(o, now))
      : [
          say(
            s,
            'No confirmed order found here.',
            'यहाँ कोई पक्का ऑर्डर नहीं मिला।',
            'Yahan koi confirmed order nahi mila.',
          ),
        ]
    return {
      reply: [...lines, ...items.map((t) => describe({...t,lang:s?.lang}, now)), items.length ? ask : '']
        .filter(Boolean)
        .join('\n'),
      selecting: list.length ? list : ['New enquiry'],
    }
  }
  if (greeting.test(text) && (items.length || orders.length)) {
    const last = items[0] || orders[0]
    const name = s?.details?.contact_name || s?.greeting || s?.name
    return {
      reply: [
        say(s, 'Welcome back', 'फिर से स्वागत है', 'Welcome back') + (name ? ', ' + name : '') + '!',
        describe({...last,lang:s?.lang}, now),
        items.length
          ? say(
              s,
              'Continue this enquiry, view my enquiries or start a new enquiry?',
              'इसे जारी रखें, पिछली पूछताछ देखें या नई शुरुआत करें?',
              'Continue karein, purani enquiries dekhein ya nayi shuru karein?',
            )
          : 'New enquiry?',
      ].join('\n'),
      selecting: items.length
        ? [last.product, 'My enquiries', 'New enquiry']
        : ['My enquiries', 'New enquiry'],
    }
  }
  if (/^(?:retry check|retry quote|retry quotation)$/i.test(text)) {
    if (s?.quote && s.quote.expires > now) return { reply: s.quote.document }
    x.intent = 'QUOTE_REQUEST'
    if (s) s.review = null
  }
  if (/^team help$/i.test(text)) {
    x.intent = 'HUMAN'
    return {}
  }
  if(s?.confirmQty && /^change quantity$/i.test(text))s.wantQuote=true
  if(s?.confirmQty && yes.test(text)){
    x.product=products.find(p=>p.product_id===s.confirmQty.pid)
    x.intent='QUOTE_REQUEST'
    x.qty=s.confirmQty.qty
  }
  const both = /^(?:both|all|dono|दोनों)$/i.test(text)
  const multiple =
    both && s?.selecting && items.length > 1 && list.every((name) => s.selecting.includes(name))
      ? items
          .map((t) => ({ product: products.find((p) => p.product_id === t.pid), qty: t.qty || 0 }))
          .filter((t) => t.product)
      : selections(text, products)
  if (multiple.length > 1) x.product = multiple[0].product
  if (!x.product && /^(?:continue|resume|जारी रखें)$/i.test(text) && items.length)
    x.product = products.find((p) => p.product_id === items[0].pid)
  if (
    !x.product &&
    (yes.test(text) || both || x.intent === 'QUOTE_REQUEST') &&
    (s?.selecting || recent[0]?.reply?.selecting)
  )
    return pick(s?.selecting || recent[0].reply.selecting)
  if (!x.product && items.length > 1 && x.intent === 'QUOTE_REQUEST' && !s?.phase) return pick()
  if (!x.product && yes.test(text) && s?.permissionPrompt && s.quote)
    return {
      reply: 'Choose Order to review the order, or Reminders yes to allow reminders.',
      keepReview: true,
    }
  if (!x.product && yes.test(text) && s?.permissionPrompt)
    return {
      reply: say(
        s,
        'Please choose Written quote or Reminders yes.',
        'Written quote या Reminders yes चुनें।',
        'Written quote ya Reminders yes chunein.',
      ),
      keepReview: true,
    }
  if (!x.product && yes.test(text) && s?.phase !== 'ESTIMATE')
    return {
      reply: s?.question || (list.length ? ask + ' ' + list.join(' · ') : 'Which material do you need?'),
      keepReview: true,
    }
  if (s?.selecting && !x.product && /^\d+$/.test(text)) return pick(s.selecting)
  if (multiple.length > 1) {
    x.product = multiple[0].product
    x.qty = multiple[0].qty
    x.intent = 'ENQUIRY'
  }
  const target = items.find((t) => t.pid === x.product?.product_id)
  if(target?.qty && !target.quote && !x.qty && multiple.length===1 && x.intent==='QUOTE_REQUEST' && !target.missing?.includes('quantity')){
    const line=target.product+' · '+target.qty+' '+target.unit.toLowerCase()+(target.unit==='Kg'?'':target.unit==='Box'?'es':'s')
    return {resume:target.id!==s?.id?target:null,confirmQty:{pid:target.pid,qty:target.qty},reply:line+'\n'+say(s,'Use the same quantity for your quotation?','इसी मात्रा का कोटेशन बनाएं?','Isi quantity ka quotation banau?')}
  }
  return { resume: target && target.id !== s?.id ? target : null, more: multiple.slice(1) }
}
function park(run, mem, s, more, now) {
  for (const { product: p, qty } of more || []) {
    const prior = mem.items.find((t) => t.pid === p.product_id)
    if (prior) {
      if (qty && qty !== prior.qty) {
        Object.assign(prior, {
          qty,
          phase: 'COLLECTING_ITEM',
          stage: 'QUALIFIED',
          status: 'NOT_REQUIRED',
          quote: null,
          review: null,
          reviewRate: null,
          offer: null,
          estimate: null,
          missing: [],
          due: null,
          activity: now,
        })
        run('UPDATE journeys SET state=? WHERE id=? AND active=0', JSON.stringify(prior), prior.id)
      }
      continue
    }
    const other = {
      id: crypto.randomUUID(),
      phone: s.phone,
      stage: 'QUALIFIED',
      phase: 'COLLECTING_ITEM',
      pid: p.product_id,
      product: p.product_name,
      unit: p.unit,
      qty,
      lang: s.lang,
      wantQuote: !!s.wantQuote,
      consent: false,
      details: {},
      missing: qty ? [] : ['quantity'],
      status: 'NOT_REQUIRED',
      count: 0,
      tries: 0,
      activity: now,
      queued: true,
    }
    run('INSERT INTO journeys VALUES(?,?,0,?,0)', other.id, s.phone, JSON.stringify(other))
  }
}
module.exports = { mentions, materialText, read, plan, park, choices, describe, greeting }
