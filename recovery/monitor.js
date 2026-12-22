const { normalize, connect, timestamp } = require('./kipps')
const { parse } = require('./dialog')
const activeStages = new Set(['NEW_LEAD', 'QUALIFIED', 'QUOTATION_SENT', 'NEGOTIATING', 'FOLLOW_UP_PENDING'])
const yes = (v) => v === true || v === 'true'
const toISO = (t) => (Number.isFinite(t) ? new Date(t).toISOString() : null)
function classify(c, contact, now, env, products, journey) {
  const f = contact?.custom_fields || {}
  const msgs = c.messages.map((m) => ({ ...m, at: timestamp(m.created_at) })).sort((a, b) => a.at - b.at)
  const buyer = msgs.findLast((m) => m.role === 'user')
  const replies = msgs.filter((m) => m.role === 'assistant' && m.at > buyer?.at)
  const last = msgs.at(-1)
  const agentReplies = replies.filter((m) => m.reply_type === 'ai' || /follow.?up/i.test(m.reply_type || ''))
  const stage = f.sales_stage || null
  const consent = yes(f.whatsapp_consent)
  const summary = {
    ending: normalize(c.phone_number).slice(-4),
    stage,
    consent,
    manual: c.manual_reply_enabled !== false,
    lastInbound: toISO(buyer?.at),
    lastMessage: toISO(last?.at),
    agentReplies: agentReplies.length,
    delivery: last?.delivery_status || null,
  }
  const stop = (reason) => ({ ...summary, reason })
  if (!contact) return stop('No matching CMS record')
  if (
    f.reengagement_status === 'OPT_OUT' ||
    ['LOST', 'ORDER_CONFIRMED'].includes(stage) ||
    f.order_id ||
    ['STOPPED', 'RECOVERED'].includes(f.reengagement_status)
  )
    return {
      ...stop('Closed or opted out'),
      blockers: [
        ['LOST','ORDER_CONFIRMED'].includes(stage) && stage,
        ['STOPPED','OPT_OUT','RECOVERED'].includes(f.reengagement_status) && f.reengagement_status,
        f.order_id && 'Order recorded',
        !consent && 'No recorded reminder consent',
        summary.manual && 'Manual chat',
      ].filter(Boolean),
    }
  if (yes(f.human_approval_required) || stage === 'APPROVAL_PENDING') return stop('Awaiting staff')
  if (journey?.replyOutcome === 'VERIFICATION_FAILED') return stop('Price or stock verification failed')
  if (summary.manual) return stop('Manual chat')
  if (!buyer || !Number.isFinite(buyer.at) || typeof buyer.content !== 'string' || !buyer.content.trim())
    return stop('No visible buyer text')
  const intent = parse(buyer.content, products).intent
  if (['STOP', 'DECLINE', 'HUMAN', 'LATER'].includes(intent)) return stop('Buyer paused or declined')
  if (last?.error_message || last?.delivery_status === 'failed') return stop('Delivery failed')
  if (now - buyer.at >= 86400000) return stop('Older than 24 hours')
  if (last.role === 'user') return stop('Waiting for first reply')
  if (!agentReplies.length || last !== agentReplies.at(-1)) return stop('Last reply not from AI')
  const reminders = agentReplies.filter(require('./observer').marker)
  summary.reminders = reminders.length
  if (reminders.length >= 2) return stop('Reminder limit reached')
  if (agentReplies.length > 1 && !reminders.length && !journey) return stop('Additional AI reply observed')
  if (!consent) return stop('No recorded reminder consent')
  if (!activeStages.has(stage)) return stop('No open CMS stage')
  if (+f.followup_count >= 2) return stop('Reminder limit reached')
  if (journey && (journey.inbound !== buyer.at || !journey.due || journey.manual || !journey.consent))
    return stop('No active local timer')
  if (!journey && env.REMINDER_OWNER !== 'kipps' && !timestamp(f.next_followup_at))
    return stop('No verified schedule')
  // Native-only review uses the historical quiet interval. It never authorizes a send.
  const due = journey ? journey.due : Math.max(last.at + (env.REMINDER_OWNER === 'kipps' ? 120000 : 0),
    timestamp(f.next_followup_at) || 0)
  summary.due = toISO(due)
  if (!summary.due || due > now) return stop('Waiting for quiet interval')
  const hour = new Date(now + 19800000).getUTCHours()
  if (hour < +env.QUIET_END || hour >= +env.QUIET_START) return stop('Local quiet hours')
  return stop(env.REMINDER_OWNER === 'n8n' ? 'Check n8n schedule' : 'Due for Kipps review')
}
function monitor(call, env, clock, products, onConversation) {
  const cms = connect(call, env),
    cache = new Map()
  let result = { state: 'starting', rows: [] },
    running = false,
    next = 0
  async function refresh() {
    if (running || next > clock()) return
    running = true
    try {
      const records = new Map()
      for (let page = 1; ; page++) {
        const r = await call(
          '/integrations/whatsapp-conversation-by-number/?page_size=100&agent=' +
            encodeURIComponent(env.AGENT_ID) +
            '&page=' +
            page,
        )
        let added = 0
        for (const c of r.results) {
          if (c.whatsapp_agent_uuid !== env.AGENT_ID) continue
          let phone
          try {
            phone = normalize(c.phone_number)
          } catch {
            continue
          }
          if (!records.has(phone)) {
            records.set(phone, c)
            added++
          } else records.set(phone, null)
        }
        if (!r.next) break
        if (!added) throw Error('pagination')
      }
      const rows = []
      for (const [phone, c] of records) {
        const ending = phone.slice(-4)
        if (!c) {
          rows.push({ ending, reason: 'Ambiguous conversation' })
          continue
        }
        try {
          const marker = [
            c.manual_reply_enabled,
            ...c.messages.map((m) => [m.id || m.created_at, m.delivery_status].join('/')),
          ].join(',')
          let hit = cache.get(phone)
          if (onConversation || !hit || hit.marker !== marker || clock() >= hit.until) {
            const contact = await cms.lookup(phone)
            const fields = contact?.custom_fields || {}
            const safe = Object.fromEntries(
              [
                'sales_stage',
                'reengagement_status',
                'whatsapp_consent',
                'order_id',
                'human_approval_required',
                'followup_count',
                'next_followup_at',
              ].map((k) => [k, fields[k]]),
            )
            hit = { marker, contact: contact ? { custom_fields: safe } : null, until: clock() + 300000 }
            cache.set(phone, hit)
          }
          const journey = await onConversation?.({ phone, c, contact: hit.contact })
          rows.push(classify(c, hit.contact, clock(), env, products, journey))
        } catch (error) {
          if (env.FAIL_FAST === 'test') throw error
          cache.delete(phone)
          rows.push({ ending, reason: 'CMS or sync unavailable' })
        }
      }
      for (const key of cache.keys()) if (!records.has(key)) cache.delete(key)
      result = { state: 'checked', checked: toISO(clock()), rows }
    } catch (error) {
      if (env.FAIL_FAST === 'test') throw error
      result = { ...result, state: 'refresh failed' }
    } finally {
      running = false
      next = clock() + 30000
    }
  }
  return { refresh, stats: () => result }
}
module.exports = { monitor, classify }
