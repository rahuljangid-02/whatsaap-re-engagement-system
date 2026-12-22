const { timestamp } = require('./kipps')
const { yes } = require('./growth')
const { parse } = require('./dialog')
const marker = (m = {}) =>
  /follow.?up/i.test(m.reply_type || '') ||
  (m.reply_type === 'ai' && /(?:^|\n)Matrix follow-up[.!]?\s*$/i.test(m.content || ''))
function context(m) {
  const t = m?.content || ''
  if (marker(m)) return 'native'
  if (/7\. (?:Not interested|नहीं चाहिए|Nahi chahiye)/i.test(t)) return 'actions'
  if (/10[.)] Ceramic Tiles/i.test(t)) return 'catalog'
  if (/create quote|billing|gstin/i.test(t)) return 'billing'
  if (/quantity|how many|कितन|kitn/i.test(t)) return 'quantity'
  return 'chat'
}
const order = ['UNKNOWN', 'ACCEPTED', 'SENT', 'DELIVERED', 'READ']
function deliveryStatus(value, error) {
  const raw = String(value || '').toUpperCase()
  if (error || ['FAILED','REJECTED','UNDELIVERABLE'].includes(raw)) return 'FAILED'
  return order.includes(raw) ? raw : 'UNKNOWN'
}
function reminderState(count, status) {
  if (status === 'FAILED') return 'DELIVERY_FAILED'
  return 'FOLLOWUP_' + count + '_' + status
}
function observe({ env, clock, one, run, active, tx, ingest, save, record, schedule, products, polling }) {
  const start = Date.parse(env.GROWTH_START)
  function receipt(m, s, phone) {
    const provider = String(m.message_id || m.id || '')
    if (!provider) return
    const status = deliveryStatus(m.delivery_status, m.error_message)
    let row = one(
      'SELECT r.* FROM receipts r JOIN attempts a ON a.id=r.attempt WHERE r.provider_id=? AND a.phone=?',
      provider,
      phone,
    )
    if (row) {
      if (
        row.status === status ||
        row.status === 'FAILED' ||
        (order.indexOf(status) < order.indexOf(row.status) && status !== 'FAILED')
      )
        return
      if (status === 'FAILED' && ['DELIVERED', 'READ'].includes(row.status)) return
      run('UPDATE receipts SET status=?,updated=? WHERE attempt=?', status, clock(), row.attempt)
      if (status !== 'FAILED' && s && row.attempt === s.episode + '#' + s.count &&
          /^FOLLOWUP_[12]_/.test(s.status) && !s.order && !s.manual) {
        s.status = reminderState(s.count, status)
        save(s)
      }
      if (status === 'FAILED') {
        run("UPDATE attempts SET status='FAILED' WHERE id=?", row.attempt)
        if (s && row.attempt === s.episode + '#' + s.count && !s.order) {
          s.status = 'DELIVERY_FAILED'
          s.due = null
          save(s)
          record('failed:' + provider, s, 'DELIVERY_FAILED', {})
        }
      }
      return
    }
    if (
      !s ||
      env.REMINDER_OWNER !== 'kipps' ||
      !marker(m) ||
      m.at <= s.inbound ||
      s.count >= 2 ||
      !s.reason ||
      s.order ||
      s.approval ||
      s.manual ||
      s.status === 'DELIVERY_FAILED'
    )
      return
    const id = s.episode + '#' + (s.count + 1)
    if (one("SELECT id FROM attempts WHERE id=? AND status!='PREVIEW'", id)) return
    tx(() => {
      run(
        'INSERT OR REPLACE INTO attempts VALUES(?,?,?,?,?,?,?,?,?,0)',
        id,
        s.id,
        phone,
        m.at,
        s.count + 1,
        s.reason,
        'KIPPS_NATIVE',
        status === 'FAILED' ? 'FAILED' : 'ACCEPTED',
        'Native quiet follow-up',
      )
      run('INSERT INTO receipts VALUES(?,?,?,?)', id, provider, status, clock())
      if (status !== 'FAILED') {
        s.count++
        s.lastFollow = m.at
        s.status = reminderState(s.count, status)
        if (!s.abandoned) {
          s.abandoned = m.at
          s.drop = s.reason
        }
        schedule(s)
      } else {
        s.due = null
        s.status = 'DELIVERY_FAILED'
      }
      record('receipt:' + provider, s, 'OUTREACH', { status })
      save(s)
    })
  }
  return async ({ phone, c, contact }) => {
    if (!Number.isFinite(start)) throw Error('missing start time')
    const msgs = c.messages
      .map((m) => ({ ...m, at: timestamp(m.created_at) }))
      .filter((m) => Number.isFinite(m.at) && m.at <= clock() + 30000)
      .sort((a, b) => a.at - b.at)
    const f = contact?.custom_fields || {}
    const manual = c.manual_reply_enabled !== false
    let s = active(phone)
    for (const [i, m] of msgs.entries()) {
      if (m.at < start) continue
      if (m.role === 'assistant') {
        receipt(m, s, phone)
        continue
      }
      if (m.role !== 'user' || (!m.id && !m.message_id) || (s && m.at <= s.inbound)) continue
      const text = typeof m.content === 'string' ? m.content.trim() : ''
      if (!text) continue
      const intent = parse(text, products).intent
      if (
        !['STOP', 'DECLINE'].includes(intent) &&
        (manual || s?.takeover || f.reengagement_status === 'OPT_OUT' || clock() - m.at > 300000)
      )
        continue
      const prev = msgs.slice(0, i).findLast((a) => a.role === 'assistant')
      const key = phone + '|' + String(m.id || m.message_id)
      if (one('SELECT id FROM processed WHERE id=?', key)) continue
      await ingest(
        {
          phone,
          event_id: String(m.id || m.message_id),
          timestamp: new Date(m.at).toISOString(),
          text,
          manual,
          observed: true,
          profileName: c.profile_name,
          context: context(prev),
        },
        true,
      )
      run('INSERT OR IGNORE INTO processed VALUES(?,?)', key, clock())
      s = active(phone)
    }
    if (s?.observed && !s.order) {
      const last = msgs.findLast((m) => m.role === 'user')
      const reply = msgs.findLast((m) => m.role === 'assistant' && m.at > s.inbound && !marker(m))
      const failed = deliveryStatus(reply?.delivery_status, reply?.error_message) === 'FAILED'
      // A read receipt proves transport only. A technical failure is not an estimate.
      const text = typeof reply?.content === 'string' ? reply.content : ''
      const unavailable = /technical (issue|problem|error)|could not reach|unable to verify|couldn't verify|could not verify|service unavailable|technical dikkat/i.test(text)
      const outcome = failed ? 'FAILED' : unavailable ? 'VERIFICATION_FAILED' : reply ? 'OBSERVED' : 'WAITING'
      const replyAt = reply?.reply_type === 'ai' && !failed && !unavailable ? reply.at : null
      const block =
        manual ||
        !!(reply && !replyAt) ||
        !!s.takeover ||
        !last ||
        last.at !== s.inbound ||
        String(last.id || last.message_id || '') !== s.inboundId ||
        ['OPT_OUT', 'STOPPED', 'RECOVERED'].includes(f.reengagement_status) ||
        yes(f.human_approval_required) ||
        f.sales_stage === 'APPROVAL_PENDING' ||
        (s.reason !== 'REPEAT' && (!!f.order_id || ['LOST', 'ORDER_CONFIRMED'].includes(f.sales_stage)))
      const permission = yes(f.whatsapp_consent) && s.status !== 'OPT_OUT' && f.reengagement_status !== 'OPT_OUT'
      if (s.replyOutcome !== outcome || s.reply !== text || s.manual !== block || s.consent !== permission || s.replyAt !== replyAt) {
        s.reply = text
        s.replyOutcome = outcome
        s.replyAt = replyAt
        s.manual = block
        s.consent = permission
        schedule(s)
        save(s)
      }
    }
    polling.checked = new Date(clock()).toISOString()
    polling.state = 'connected'
    return s
  }
}
module.exports = { observe, marker, deliveryStatus, reminderState }
