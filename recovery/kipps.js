const root = '/api/v1/contacts/',
  contacts = root + 'contacts/',
  wa = '/integrations/external/whatsapp/'
function normalize(value) {
  if (typeof value !== 'string' || !/^[+()\d\s.-]+$/.test(value)) throw Error('phone')
  let digits = value.replace(/\D/g, '').replace(/^00/, '')
  if (digits.length === 10 && !value.startsWith('+')) digits = '91' + digits
  if (!/^[1-9]\d{7,14}$/.test(digits)) throw Error('phone')
  return '+' + digits
}
const date = (t) => (t ? new Date(t).toISOString() : '')
// Kipps also returns UTC times without an offset. Keep Windows and Docker consistent.
const timestamp = (v) =>
  Date.parse(typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(v) ? v + 'Z' : v)
function retailerProfile(contact) {
  const clean = (value) => {
    const v = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
    return !v ||
      /^(retailer|customer|unknown|n\/?a|null|undefined|none|skip|pickup|[-.]+|[+()\d\s.-]+)$/i.test(v)
      ? ''
      : v
  }
  const f = contact?.custom_fields || {}
  const business = clean(f.business_name)
  const personal = [contact?.first_name, contact?.last_name].map(clean).filter(Boolean).join(' ')
  return { name: business || personal, city: clean(f.city) }
}
function fields(s) {
  return {
    ...require('./growth').contactFields(s),
    ...(s.details ? {journey_phase:s.phase || s.stage,missing_fields:(s.missing||[]).join(', '),
      ...(s.details.contact_name?{contact_name:s.details.contact_name}:{}),
      ...(s.details.billing_type?{billing_type:s.details.billing_type}:{}),
      ...(s.details.fulfilment?{fulfilment:s.details.fulfilment}:{})} : {}),
    business_name: s.details?.business_name || s.name,
    city: s.city,
    product_required: s.product || '',
    required_quantity: s.qty,
    quoted_amount: (s.quote?.total || 0) / 100,
    sales_stage: s.stage,
    conversation_summary: [s.stage, s.product, s.qty, s.reason, s.reply]
      .filter(Boolean)
      .join(' · ')
      .slice(0, 480),
    customer_priority: s.priority,
    enquiry_id: s.id,
    quotation_id: s.quote?.id || '',
    last_activity_at: date(s.activity),
    last_customer_message_at: date(s.inbound),
    last_followup_at: date(s.lastFollow),
    next_followup_at: date(s.due),
    followup_count: s.count,
    last_message: s.message,
    objection: ['PRICE_HIGH', 'DISCOUNT'].includes(s.reason) ? s.reason : '',
    customer_intent: s.intent,
    whatsapp_consent: s.details && !s.consent && !s.remindersDeclined && s.status!=='OPT_OUT' ? undefined : s.consent,
    reengagement_status: s.status,
    negotiation_attempts: s.tries,
    requested_discount: s.requested || 0,
    offered_discount: s.offered || 0,
    human_approval_required: !!s.approval,
    order_id: s.order || '',
    recovered_revenue: (s.revenue || 0) / 100,
    conversion_source: s.source || '',
  }
}
function connect(call, env) {
  const allowed = (s) =>
    !!(
      (s.observed && env.AGENT_SCOPE === 'all' && env.AGENT_ID && s.inbound >= Date.parse(env.GROWTH_START)) ||
      (env.TEST_PHONE && s.phone === normalize(env.TEST_PHONE))
    )
  async function history(phone) {
    const query = phone.startsWith('+91') ? phone.slice(3) : phone.slice(1)
    const r = await call(
      '/integrations/whatsapp-conversation-by-number/?page_size=100&search=' + encodeURIComponent(query),
    )
    const exact = r.results.filter((c) => normalize(c.phone_number) === phone)
    const rows = exact.filter((c) => c.whatsapp_agent_uuid === env.AGENT_ID)
    if (r.next || rows.length > 1) throw Error('ambiguous')
    if (!rows.length) throw Error(exact.length ? 'different agent' : 'no conversation')
    const c = rows[0],
      messages = c.messages
        .filter((x) => x.role === 'user')
        .sort((a, b) => timestamp(a.created_at) - timestamp(b.created_at))
    const replies = c.messages
      .filter((m) => m.role === 'assistant')
      .sort((a, b) => timestamp(a.created_at) - timestamp(b.created_at))
    if (!messages.length) throw Error(c.manual_reply_enabled !== false ? 'manual' : 'awaiting first message')
    return messages.map((m,index) => {
      const at = timestamp(m.created_at)
      if (!Number.isFinite(at)) throw Error('missing message')
      const until=messages[index+1] ? timestamp(messages[index+1].created_at) : Infinity
      const after = replies.filter((r) => timestamp(r.created_at) > at && timestamp(r.created_at)<until)
      const text = typeof m.content === 'string' ? m.content.trim() : ''
      return {
        manual: c.manual_reply_enabled !== false,
        id: String(m.id || m.message_id || ''),
        text,
        at,
        name: c.profile_name,
        outbound: after.length,
        replyText: after.at(-1)?.content,
        lastReply: timestamp(after.at(-1)?.created_at),
        delivery: after.at(-1)?.delivery_status || null,
        failed: !!after.at(-1)?.error_message || String(after.at(-1)?.delivery_status).toLowerCase() === 'failed',
      }
    })
  }
  const latest = async (phone) => {
    const last = (await history(phone)).at(-1)
    if (!last.id || !last.text) throw Error('missing message')
    return last
  }
  async function lookup(phone) {
    const q = phone.startsWith('+91') ? phone.slice(3) : phone.slice(1)
    const r = await call(contacts + '?search=' + encodeURIComponent(q) + '&page_size=100')
    const rows = r.results.filter((c) => normalize(c.phone_number) === phone)
    if (r.next || rows.length > 1) throw Error('ambiguous')
    if (!rows.length) return null
    const contact = await call(contacts + rows[0].id + '/')
    if (normalize(contact.phone_number) !== phone) throw Error('identity')
    return contact
  }
  async function sync(s) {
    if (!['name', 'id'].includes(env.FIELD_KEY) || !allowed(s)) throw Error('mapping')
    let c = await lookup(s.phone)
    if (!c) {
      try {
        await call(contacts, 'POST', {
          phone_number: s.phone,
          first_name: s.name || 'Retailer',
          source: 'WHATSAPP',
        })
      } catch (e) {
        if (!/ 40[09]/.test(e.message)) throw e
      }
      c = await lookup(s.phone)
    }
    if (!c) throw Error('create')
    // Do not clear a newer staff/closure decision during the pre-send sync.
    const current = c.custom_fields || {}
    if (current.enquiry_id === s.id && !s.order && !s.decision && s.status !== 'OPT_OUT' &&
        ((current.order_id && !s.order) ||
          (['STOPPED', 'RECOVERED'].includes(current.reengagement_status) && s.status !== current.reengagement_status) ||
          (!s.approval && (current.sales_stage === 'APPROVAL_PENDING' ||
            [true, 'true'].includes(current.human_approval_required)))))
      throw Error('CMS hold')
    if (
      (c.custom_fields?.reengagement_status === 'OPT_OUT' && s.status !== 'OPT_OUT') ||
      (s.consent && String(c.custom_fields?.whatsapp_consent) === 'false')
    )
      throw Error('consent revoked')
    if (s.observed && s.reason === 'REPEAT' && !require('./growth').yes(c.custom_fields?.reorder_consent))
      throw Error('reorder revoked')
    if (
      c.custom_fields?.enquiry_id === s.id &&
      ['LOST', 'ORDER_CONFIRMED'].includes(c.custom_fields.sales_stage) &&
      s.stage !== c.custom_fields.sales_stage
    )
      throw Error('closed in CMS')
    if (
      (s.observed || s.details) &&
      Number.isFinite(timestamp(c.custom_fields?.last_customer_message_at)) &&
      timestamp(c.custom_fields.last_customer_message_at) > s.inbound
    )
      throw Error('newer CMS record')
    const defs = await call(root + 'custom-fields/'),
      missing = [],
      updates = {},
      names = {}
    for (const [name, value] of Object.entries(fields(s))) {
      if (value === undefined) continue
      if (s.observed && !s.order && ['quoted_amount', 'quotation_id'].includes(name)) continue
      // In native mode the agent remains authoritative for issued quotes and live sales stages.
      if (s.observed && env.REMINDER_OWNER === 'kipps') {
        if (
          [
            'quoted_amount',
            'quotation_id',
            'conversation_summary',
            'order_id',
            'conversion_source',
            'recovered_revenue',
          ].includes(name) &&
          !s.order
        )
          continue
        if (
          ['sales_stage', 'reengagement_status'].includes(name) &&
          !s.order &&
          !s.approval &&
          !s.decision &&
          !['OPT_OUT', 'STOPPED'].includes(s.status)
        )
          continue
        if (name === 'whatsapp_consent' && s.status !== 'OPT_OUT') continue
        if (name === 'next_followup_at') continue
      }
      const def = defs.find((f) => f.name === name)
      if (!def || (def.type === 'single_select' && !def.options.includes(value))) {
        missing.push(name)
        continue
      }
      // Only apply explicit business corrections. Never copy a personal name to business_name.
      if (['business_name', 'city'].includes(name) && !(name==='business_name' && s.details?.business_name && (!current.business_name || s.message?.toLowerCase().includes(s.details.business_name.toLowerCase())))) continue
      if (
        ['restock_consent', 'reorder_consent'].includes(name) &&
        String(c.custom_fields?.[name]) === 'false' &&
        value === true
      )
        continue
      updates[def[env.FIELD_KEY]] = value
      names[def[env.FIELD_KEY]] = def[env.READ_KEY || env.FIELD_KEY]
    }
    const tags = [
      ...new Set([...(c.tags || []).map((t) => (typeof t === 'string' ? t : t.name)), 'Matrix Retailer']),
    ]
    const custom_fields = {}
    for (const [k, v] of Object.entries(c.custom_fields || {})) {
      const def = defs.find((f) => f.id === k || f.name === k)
      custom_fields[def?.[env.FIELD_KEY] || k] = v
    }
    const url = contacts + c.id + '/'
    await call(url, 'PATCH', { custom_fields: { ...custom_fields, ...updates }, tags })
    const check = await call(url)
    if (
      normalize(check.phone_number) !== s.phone ||
      !tags.every((t) => check.tags.some((v) => (v.name || v) === t)) ||
      Object.entries(updates).some(([k, v]) => String(check.custom_fields[names[k]] ?? '') !== String(v))
    )
      throw Error('readback')
    return { missing }
  }
  async function check(s) {
    const c = await lookup(s.phone),
      f = c.custom_fields
    if (env.READ_KEY === 'id' || (env.FIELD_KEY === 'id' && !env.READ_KEY)) {
      for (const d of await call(root + 'custom-fields/')) f[d.name] = f[d.id]
    }
    if (
      ![true, 'true'].includes(f.whatsapp_consent) ||
      f.enquiry_id !== s.id ||
      f.sales_stage !== s.stage ||
      f.reengagement_status !== s.status
    )
      return false
    if (f.order_id || [true, 'true'].includes(f.human_approval_required)) return false
    if (
      (s.reason === 'STOCK' && ![true, 'true'].includes(f.restock_consent)) ||
      (s.reason === 'REPEAT' && ![true, 'true'].includes(f.reorder_consent))
    )
      return false
    const last = await latest(s.phone)
    return !last.manual && last.id === s.inboundId && last.at === s.inbound && last.text === s.message &&
      !last.failed && !(last.lastReply > Math.max(s.replyAt || 0, s.lastFollow || 0, s.inbound))
  }
  async function templates() {
    const list = await call(wa + 'templates/?agent_uuid=' + encodeURIComponent(env.AGENT_ID))
    const rows = Array.isArray(list) ? list : list.results
    if (!Array.isArray(rows)) throw Error('template discovery')
    return rows.filter((t) => String(t.status).toUpperCase() === 'APPROVED')
  }
  async function ready(s, d) {
    const config = JSON.parse(env.TEMPLATES || '{}')[d.strategy + '_' + s.lang + '_' + (s.count + 1)]
    if (!config?.name || !config.approved) return false
    const matches = (await templates()).filter(
      (t) => t.name === config.name && (!config.language || config.language === t.language),
    )
    return matches.length === 1
  }
  async function send(s, d) {
    if (!env.AGENT_ID || !allowed(s) || env.REMINDER_OWNER !== 'n8n' || env.KIPPS_QUIET_DISABLED !== 'true')
      throw Error('target')
    const config = JSON.parse(env.TEMPLATES || '{}')[d.strategy + '_' + s.lang + '_' + (s.count + 1)]
    if (!config?.name || config.approved !== true) throw Error('template')
    const resolved = values(s, d)
    const parameters = {}
    for (const [key, value] of Object.entries(config.variables)) {
      if (!resolved[value]) throw Error('variable')
      // Template variables must stay on one line.
      parameters[key] = String(resolved[value]).replace(/\s*\n\s*/g, ' · ').replace(/\s+/g, ' ')
    }
    const r = await call(wa + 'send-template/', 'POST', {
      agent_uuid: env.AGENT_ID,
      to: s.phone,
      template_name: config.name,
      parameters,
    })
    if (!r.message_id || r.error || r.success === false || /failed|rejected/i.test(r.status))
      throw Error('unknown receipt')
    return { message_id: r.message_id, status: r.status || 'accepted' }
  }
  // Every value must resolve before an attempt is recorded, otherwise it would be stuck in review.
  function values(s, d) {
    const estimate = s.observed && s.reason === 'QUOTE'
    return {
      name: s.name || s.greeting || ['there', 'जी', 'ji'][s.lang],
      product: s.product || ['building materials', 'निर्माण सामग्री', 'building material'][s.lang],
      quantity: s.qty,
      // A local estimate is not a written quotation, so never expose its amount.
      amount: estimate ? undefined : s.quote?.total / 100,
      message: d.message,
    }
  }
  function configured(s, d) {
    const cfg = JSON.parse(env.TEMPLATES || '{}')[d.strategy + '_' + s.lang + '_' + (s.count + 1)]
    return !!(cfg?.approved === true && cfg.name && cfg.variables && Object.keys(cfg.variables).length &&
      Object.values(cfg.variables).every((v) => values(s, d)[v]))
  }
  return { sync, latest, history, lookup, check, send, configured, ready, templates }
}
module.exports = { connect, fields, normalize, retailerProfile, timestamp }
