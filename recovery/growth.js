const DAY = 86400000,
  IST = 19800000
const languages = ['English', 'Hindi', 'Hinglish']
const yes = (v) => v === true || v === 'true'
const date = (t) => (t ? new Date(t).toISOString() : '')
const open = (s) => !['LOST', 'ORDER_CONFIRMED'].includes(s.stage) && !s.manual && !s.approval
function preferences(s, text, f = {}) {
  const t = text.toLowerCase().trim()
  const lang = languages.indexOf(f.preferred_language)
  if (lang >= 0 && !s.languageKnown) s.lang = lang
  if (/\benglish\b/.test(t)) s.lang = 0
  if (/\bhinglish\b/.test(t)) s.lang = 2
  else if (/\bhindi\b|हिंदी/.test(t)) s.lang = 1
  const when = t.match(
    /(?:remind|contact|message|call|याद|संपर्क).*?\b(?:at |after )?(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\b/,
  )
  if (s.intent !== 'LATER' && when && +when[1] >= 1 && +when[1] <= 12)
    s.contactTime =
      String((+when[1] % 12) + (when[3] === 'pm' ? 12 : 0)).padStart(2, '0') + ':' + (when[2] || '00')
  else if (/^([01]\d|2[0-3]):[0-5]\d$/.test(f.preferred_contact_time)) s.contactTime = f.preferred_contact_time
  if (f.reorder_consent != null) s.reorder = yes(f.reorder_consent)
  if (f.restock_consent != null && f.product_required === s.product) s.restock = yes(f.restock_consent)
  if (
    /^(?:notify me when (?:back in stock|available)|restock alerts? on|stock aaye to batana|स्टॉक आने पर बताएं)[.!]?$/.test(
      t,
    ) &&
    s.pid
  )
    s.restock = true
  if (/^(?:remind me to reorder|reorder reminders? on|dobara yaad dilana|दोबारा याद दिलाना)[.!]?$/.test(t))
    s.reorder = true
  if (/^reorder reminders? off/.test(t)) s.reorder = false
  if (/^restock alerts? off/.test(t)) s.restock = false
  if (s.intent === 'STOP') s.reorder = s.restock = false
  if (['DISCOUNT', 'LOWER', 'PRICE_HIGH'].includes(s.intent)) s.priceConcern = true
}
// One-off callbacks use the buyer's event time, never the polling time or host timezone.
function callback(text, at) {
  const duration = text.match(/\b(\d+)\s*(minutes?|mins?|hours?|घंटे|मिनट)/i)
  if (duration) {
    const delay = Number(duration[1]) * 60000 * (/hour|घंटे/i.test(duration[2]) ? 60 : 1)
    return delay > 0 && Number.isFinite(new Date(at + delay).getTime()) ? at + delay : null
  }
  const tomorrow = /tomorrow|कल/i.test(text)
  const match = text.toLowerCase().match(/\b(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\b|\b([01]\d|2[0-3]):([0-5]\d)\b/)
  if (!match) return tomorrow && !/\d/.test(text) ? at + DAY : null
  if (match[1] && (+match[1] < 1 || +match[1] > 12)) return null
  const hour = match[4] ?? (+match[1] % 12 + (match[3] === 'pm' ? 12 : 0))
  const start = tomorrow ? (Math.floor((at + IST) / DAY) + 1) * DAY - IST : at + 1
  return atPreferred(start, hour + ':' + (match[2] || match[5] || '00'))
}
function atPreferred(t, time) {
  if (!time || !t) return t
  const [h, m] = time.split(':').map(Number)
  const target = Math.floor((t + IST) / DAY) * DAY - IST + (h * 60 + m) * 60000
  return target < t ? target + DAY : target
}
function memory(s, all, one, run, delays, env) {
  const orders = all(
    "SELECT o.at,o.amount,json_extract(j.state,'$.product') product FROM orders o JOIN journeys j ON j.id=o.journey WHERE j.phone=? ORDER BY o.at",
    s.phone,
  )
  const totals = new Map(),
    times = []
  let sum = 0
  for (const o of orders) {
    sum += o.amount
    totals.set(o.product, 1 + (totals.get(o.product) || 0))
    if (o.product === s.product) times.push(o.at)
  }
  const preferred = [...totals].sort((a, b) => b[1] - a[1])[0]?.[0]
  const days = [...new Set(times.map((t) => Math.floor((t + IST) / DAY)))]
  const gaps = days
    .slice(1)
    .map((d, i) => d - days[i])
    .sort((a, b) => a - b)
  const frequency =
    gaps.length >= 2 ? (gaps[Math.floor(gaps.length / 2)] + gaps[Math.floor((gaps.length - 1) / 2)]) / 2 : null
  const old = JSON.parse(one('SELECT profile FROM memory WHERE phone=?', s.phone)?.profile || '{}')
  const signals = {
    product: s.pid ? 15 : 0,
    quantity: s.qty ? 15 : 0,
    quote: s.quote ? 25 : 0,
    repeat: orders.length ? 20 : 0,
    engagement: s.priceConcern || s.reason === 'PENDING' ? 15 : 0,
    permission: s.consent ? 10 : 0,
  }
  const score = open(s) ? Object.values(signals).reduce((a, b) => a + b, 0) : 0
  const cohort = s.drop || s.reason
  // Estimate only from other closed, reached journeys with the same recorded drop-off.
  const sample = one(
    "SELECT count(*) n,coalesce(sum(o.recovered),0) wins FROM journeys j LEFT JOIN orders o ON j.id=o.journey WHERE j.phone<>? AND json_extract(state,'$.drop')=? AND json_extract(state,'$.stage') IN ('LOST','ORDER_CONFIRMED') AND EXISTS(SELECT 1 FROM attempts WHERE journey=j.id AND status='ACCEPTED')",
    s.phone,
    cohort || '',
  )
  const next =
    s.order &&
    s.stage === 'ORDER_CONFIRMED' &&
    s.reorder &&
    s.consent &&
    times.length &&
    (frequency || env.MODE === 'demo')
      ? atPreferred(
          times.at(-1) + (env.MODE === 'demo' ? delays.REPEAT * 60000 : frequency * DAY),
          s.contactTime,
        )
      : null
  const profile = {
    preferred: preferred || old.preferred,
    orders: orders.length,
    average: orders.length ? Math.round(sum / orders.length) / 100 : undefined,
    lifetime: sum / 100,
    last: orders.at(-1)?.at,
    frequency,
    sensitivity: s.priceConcern ? 'Asked about price' : old.sensitivity,
    score,
    signals,
    probability: sample.n >= 10 ? Math.round((100 * sample.wins) / sample.n) : null,
    sample: sample.n,
    next,
  }
  s.profile = profile
  run('INSERT OR REPLACE INTO memory VALUES(?,?)', s.phone, JSON.stringify(profile))
}
function contactFields(s) {
  const p = s.profile || {}
  const candidate = s.quote?.id && s.quote?.expires && open(s) && s.reason !== 'CALLBACK'
  return {
    preferred_language: languages[s.lang],
    preferred_product: p.preferred,
    average_order_value: p.average,
    last_order_date: date(p.last) || undefined,
    purchase_frequency: p.frequency ?? undefined,
    price_sensitivity: p.sensitivity,
    lifetime_revenue: p.orders ? p.lifetime : undefined,
    dropoff_reason: s.abandoned ? s.drop || '' : '',
    recovery_score: p.score,
    recovery_probability: p.probability ?? undefined,
    preferred_contact_time: s.contactTime,
    next_reorder_at: date(p.next),
    restock_consent: s.restock,
    reorder_consent: s.reorder,
    pending_offer: candidate
      ? [
          s.offer ? 'OFFER' : 'ESTIMATE',
          s.product,
          s.qty,
          s.unit,
          'INR ' + (s.offer || s.quote.unit) / 100 + ' each',
          'INR ' + ((s.offer || s.quote.unit) * s.qty) / 100 + ' total',
          'until ' + date(s.quote.expires),
          'ref ' + s.quote.id.slice(0, 8),
        ].join(' · ')
      : '',
  }
}
function insights(states, current, all, now) {
  const products = new Map(),
    queue = []
  let risk = 0,
    won = 0,
    negotiated = 0
  for (const s of states) {
    const key = s.product || 'Unselected'
    if (!products.has(key))
      products.set(key, {
        product: key,
        enquiries: 0,
        dropped: 0,
        orders: 0,
        recovered: 0,
        risk: 0,
        revenue: 0,
      })
    const row = products.get(key)
    row.enquiries++
    if (s.abandoned) row.dropped++
    if (s.tries) {
      negotiated++
      if (s.order) won++
    }
    if (s.order) {
      row.orders++
      if (s.revenue) {
        row.recovered++
        row.revenue += s.revenue / 100
      }
    }
  }
  for (const s of current) {
    const amount =
      open(s) && s.abandoned && s.quote?.expires > now ? ((s.offer || s.quote.unit) * s.qty) / 100 : 0
    risk += amount
    products.get(s.product || 'Unselected').risk += amount
    const p = s.profile || {}
    queue.push({
      id: s.id,
      ending: s.phone.slice(-4),
      stage: s.stage, phase:s.phase, missing:s.missing,
      product: s.product,
      qty: s.qty,
      reason: s.reason,
      score: p.score,
      signals: p.signals,
      probability: p.probability,
      sample: p.sample,
      due: s.due,
      next: p.next,
      last: s.activity,
      amount,
      orders: p.orders,
      preferred: p.preferred,
      frequency: p.frequency,
      language: languages[s.lang],
      permission: s.consent,
      status: s.manual ? (s.observed && !s.takeover ? 'ON_HOLD' : 'HUMAN') : s.status,
      chatClosed: !!s.conversationClosed,
      reminders: s.count || 0,
      waitingForSelection: !!s.selecting,
      timeline: all(
        "SELECT at,kind,json_extract(data,'$.reply.stage') stage FROM events WHERE journey=? ORDER BY at DESC LIMIT 10",
        s.id,
      ),
    })
  }
  return {
    products: [...products.values()],
    risk,
    negotiated,
    won,
    queue: queue.sort((a, b) => (b.score || 0) - (a.score || 0)),
    delivery: all('SELECT status,count(*) n FROM receipts GROUP BY status'),
    reviews: all(
      "SELECT a.at,a.status,a.reason,substr(a.phone,-4) ending FROM attempts a WHERE status IN ('FAILED','REVIEW','SENDING') ORDER BY at DESC LIMIT 20",
    ),
  }
}
module.exports = { preferences, memory, contactFields, insights, atPreferred, yes, callback }
