// A callback is a separate buyer request. It is never a fallback for a missed reminder.
const { normalize } = require('./kipps')
const windowMs = 5 * 60000
function endpoint(env) {
  if (
    env.VOICE_ENABLED !== 'true' ||
    env.STAGED_SALES !== 'true' ||
    env.SYNC_CMS !== 'true' ||
    env.AGENT_SCOPE !== 'test' ||
    !env.TEST_PHONE ||
    !env.AGENT_ID ||
    !env.VOICE_API_KEY ||
    !env.VOICE_WEBHOOK
  )
    return
  let url
  try {
    url = new URL(env.VOICE_WEBHOOK)
  } catch {
    return
  }
  if (
    url.protocol !== 'https:' ||
    !/(^|\.)kipps\.ai$/i.test(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname === '/'
  )
    return
  return url
}
function state(s, env, now) {
  if (s.voiceDispatch) return s.voiceDispatch
  if (
    !s.voiceRequest ||
    s.voiceInbound !== s.inboundId ||
    s.manual ||
    s.approval ||
    s.takeover ||
    s.observed ||
    s.order ||
    s.stage === 'LOST' ||
    s.conversationClosed ||
    s.status === 'OPT_OUT' ||
    !Number.isFinite(s.voice)
  )
    return 'BLOCKED'
  if (now > s.voice + windowMs) return 'EXPIRED'
  if (!endpoint(env) || s.phone !== normalize(env.TEST_PHONE)) return 'REVIEW_ONLY'
  return now < s.voice ? 'WAITING' : 'DUE'
}
async function dispatch(s, request, { env, cms, clock, mark, transport = fetch }) {
  const allowed = () => s && request && s.voiceRequest === request && state(s, env, clock()) === 'DUE'
  if (!allowed()) throw Error('callback unavailable')
  const contact = await cms.lookup(s.phone)
  const f = contact?.custom_fields
  const last = await cms.latest(s.phone)
  if (
    !allowed() ||
    !f ||
    f.enquiry_id !== s.id ||
    f.sales_stage !== s.stage ||
    ['OPT_OUT', 'STOPPED', 'RECOVERED', 'ESCALATED'].includes(f.reengagement_status) ||
    f.order_id ||
    String(f.human_approval_required) === 'true' ||
    last.manual ||
    last.failed ||
    last.id !== s.inboundId ||
    last.at !== s.inbound ||
    last.text !== s.message
  )
    throw Error('callback needs review')
  // Persist before making the only request. A crash or timeout must not place a second call.
  mark('SUBMITTING')
  let status = 'CHECK_PROVIDER'
  try {
    const res = await transport(endpoint(env), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Api-Key ' + env.VOICE_API_KEY },
      body: JSON.stringify({ phone: s.phone }),
    })
    if (res.ok) status = 'SUBMITTED'
  } catch {
    /* uncertain outcome remains held for manual review */
  }
  mark(status)
  return { status }
}
module.exports = { state, dispatch }
