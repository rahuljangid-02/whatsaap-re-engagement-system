const fs = require('node:fs'),
  http = require('node:http'),
  { claim, call } = require('./transport')
const env = process.env
const api = '/api/v1/contacts/',
  wa = '/integrations/external/whatsapp/'
async function inspect() {
  const result = {}
  for (const [key, path] of Object.entries({
    agents: wa + 'agents/',
    fields: api + 'custom-fields/',
    tags: api + 'tags/',
    conversations: '/integrations/whatsapp-conversation-by-number/?page_size=1',
  })) {
    try {
      let r = await call(path),
        rows = Array.isArray(r) ? r : r.results
      result[key] =
        key === 'conversations'
          ? { keys: Object.keys(r), row: Object.keys(rows?.[0] || {}) }
          : key === 'tags'
            ? rows.length
            : rows
    } catch (e) {
      result[key] = e.message
    }
  }
  for (const a of Array.isArray(result.agents) ? result.agents : []) {
    try {
      a.templates = await call(wa + 'templates/?agent_uuid=' + a.id)
      for (const t of a.templates.slice(0, 12))
        t.fields = await call(
          wa + 'template-fields/?agent_uuid=' + a.id + '&template_id=' + encodeURIComponent(t.id),
        )
    } catch (e) {
      a.error = e.message
    }
  }
  fs.writeFileSync('/store/discovery.json', JSON.stringify(result, null, 2))
  return result
}
let engine
function getEngine() {
  const file = env.SYNC_CMS === 'true' ? '/store/connected.sqlite' : '/store/sales.sqlite'
  return (engine ??= require('./engine').build(file, '/catalog', env, call))
}
if(env.COMPOSE_PROJECT_NAME==='matrix-next' && env.SYNC_CMS==='false' && env.LIVE_SEND==='false')
  setInterval(()=>getEngine().tick().catch(e=>console.error(e.name)),15000).unref()
http
  .createServer(async (req, res) => {
    const send = (data, status = 200, type = 'application/json') => {
      res.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      })
      res.end(type === 'application/json' ? JSON.stringify(data) : data)
    }
    try {
      const path = req.url.slice(1)
      if (req.method === 'GET' && ['', 'dash.js'].includes(path))
        return send(
          fs.readFileSync('/app/' + (path || 'index.html')),
          200,
          path ? 'application/javascript' : 'text/html',
        )
      if (req.method !== 'POST') return send({}, 405)
      const local = env.OPERATOR_KEY && req.headers['x-operator'] === env.OPERATOR_KEY
      const bridge = env.BRIDGE_KEY && req.headers['x-matrix'] === env.BRIDGE_KEY
      if (
        !(
          (local && ['inspect', 'decision', 'stats', 'probe', 'document', 'simulate', 'callback'].includes(path)) ||
          (bridge && ['claim/kipps', 'claim/ai', 'event', 'tick', 'decision'].includes(path))
        )
      )
        return send({}, 403)
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 16000) return send({}, 413)
      }
      const body = JSON.parse(raw || '{}')
      if (local && path === 'decision' && env.COMPOSE_PROJECT_NAME==='matrix-next' && env.LIVE_SEND==='false' && env.SYNC_CMS==='false') return send(await getEngine().decision(body))
      if (local && path === 'decision') {
        const response = await fetch('http://n8n:5678/webhook/matrix-decision', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'X-Operator': env.OPERATOR_KEY },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(46000),
        })
        if (!response.ok) return send({}, 422)
        return send(await response.json())
      }
      if (path.startsWith('claim/')) return send(claim(path.split('/')[1], body.id))
      if (path === 'inspect') return send(await inspect())
      if (path === 'probe' && body.action === 'diagnose') {
        const r = await call(
          '/integrations/whatsapp-conversation-by-number/?page_size=100&agent=' +
            encodeURIComponent(env.AGENT_ID),
        )
        return send(require('./diagnose')(r, env))
      }
      if (path === 'probe' && body.action === 'timeline') {
        const { normalize } = require('./kipps')
        const phone = normalize(env.TEST_PHONE)
        const r = await call(
          '/integrations/whatsapp-conversation-by-number/?page_size=100&agent=' +
            encodeURIComponent(env.AGENT_ID),
        )
        const summary = r.results.map((c) => {
          const msgs = [...c.messages].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
          const test = normalize(c.phone_number) === phone
          const latest = msgs.at(-1)
          return {
            test,
            manual: c.manual_reply_enabled,
            total: c.total_messages,
            shown: msgs.length,
            more: c.has_more_messages,
            last: latest?.created_at,
            role: latest?.role,
            delivery: latest?.delivery_status,
            failed: !!latest?.error_message,
            timeline: test
              ? msgs
                  .slice(-8)
                  .map((m) => ({
                    at: m.created_at,
                    role: m.role,
                    delivery: m.delivery_status,
                    type: m.reply_type,
                    error: !!m.error_message,
                  }))
              : undefined,
          }
        })
        return send({
          conversations: summary.length,
          latest: summary.sort((a, b) => Date.parse(b.last) - Date.parse(a.last)).slice(0, 8),
          test: summary.find((s) => s.test),
        })
      }
      if (
        path === 'probe' &&
        body.action === 'enroll' &&
        env.SYNC_CMS === 'true' &&
        env.TEST_CONSENT === 'true'
      ) {
        const { connect, normalize } = require('./kipps'),
          cms = connect(call, env),
          phone = normalize(env.TEST_PHONE)
        const contact = await cms.lookup(phone),
          fields = contact?.custom_fields || {}
        if (!contact || fields.reengagement_status === 'OPT_OUT' || String(fields.whatsapp_consent) === 'false')
          return send({ blocked: 'consent conflict' })
        if (fields.whatsapp_consent == null || fields.whatsapp_consent === '') {
          await call(api + 'contacts/' + contact.id + '/', 'PATCH', {
            custom_fields: { ...fields, whatsapp_consent: true },
          })
        }
        const readback = await cms.lookup(phone)
        const r = await call(
          '/integrations/whatsapp-conversation-by-number/?page_size=100&search=' +
            encodeURIComponent(phone.slice(3)),
        )
        const rows = r.results.filter(
          (c) => normalize(c.phone_number) === phone && c.whatsapp_agent_uuid === env.AGENT_ID,
        )
        return send({
          consent: String(readback.custom_fields.whatsapp_consent) === 'true',
          matches: rows.length,
          conversations: rows.map((c) => ({
            manual: c.manual_reply_enabled,
            total: c.messages.length,
            inbound: c.messages.filter((m) => m.role === 'user').length,
            messageTypes: [
              ...new Set(
                c.messages
                  .filter((m) => m.role === 'user')
                  .map((m) =>
                    [
                      !!m.id,
                      !!m.message_id,
                      typeof m.content,
                      !!m.content?.length,
                      !!Date.parse(m.created_at),
                    ].join('/'),
                  ),
              ),
            ],
          })),
        })
      }
      if (path === 'probe' && body.action === 'readiness') {
        const { connect, normalize } = require('./kipps'),
          cms = connect(call, env),
          phone = normalize(env.TEST_PHONE)
        const info = {}
        const check = async (name, fn) => {
          try {
            info[name] = await fn()
          } catch (e) {
            info[name] = e.message
          }
        }
        await check('contact', async () => {
          const c = await cms.lookup(phone)
          const profile = require('./kipps').retailerProfile(c)
          return c
            ? {
                matched: true,
                hasBillingName: !!profile.name,
                hasCity: !!profile.city,
                stage: c.custom_fields?.sales_stage,
                consent: c.custom_fields?.whatsapp_consent,
                status: c.custom_fields?.reengagement_status,
              }
            : { matched: false }
        })
        await check('conversation', async () => {
          const m = await cms.latest(phone)
          return { manual: m.manual, at: new Date(m.at).toISOString() }
        })
        await check('templates', async () =>
          (await call(wa + 'templates/?agent_uuid=' + env.AGENT_ID)).map((t) => ({
            name: t.name,
            language: t.language,
          })),
        )
        await check('alternate', async () => {
          const r = await call('/integrations/get-whatsapp-templates/?whatsapp_agent_id=' + env.AGENT_ID)
          const rows = Array.isArray(r) ? r : r.templates || r.data || r.results
          return Array.isArray(rows)
            ? rows.map((t) => ({ name: t.name, status: t.status, language: t.language }))
            : Object.keys(r)
        })
        await check('numbers', async () =>
          (await call('/integrations/whatsapp-user/')).map((n) => ({
            status: n.status,
            manual: n.manual_reply_enabled,
            quietKeys: Object.keys(n.additional_data || {}).filter((k) => /follow|quiet/i.test(k)),
          })),
        )
        return send(info)
      }
      if (path === 'probe' && body.action === 'growth' && fs.existsSync('/store/add-growth-fields')) {
        fs.unlinkSync('/store/add-growth-fields')
        return send(await require('./fields')(call))
      }
      if (path === 'probe' && body.action === 'migrate' && fs.existsSync('/store/allow-migration')) {
        fs.unlinkSync('/store/allow-migration')
        return send(await require('./migrate')(call))
      }
      if (path === 'probe' && body.action === 'ai') {
        const result = await require('./ai').classifier(
          call,
          Date.now,
        )({ text: 'Can we discuss the cost? It is beyond my budget.' })
        return send({ intent: result?.intent || 'fallback' })
      }
      if (path === 'probe') return send({}, 403)
      if (!fs.existsSync('/app/engine.js')) return send({ ready: false }, 503)
      const app = getEngine()
      if(path==='simulate'){
        if(env.MODE!=='demo'||env.SYNC_CMS!=='false'||env.LIVE_SEND!=='false'||env.USE_AI!=='false'||env.COMPOSE_PROJECT_NAME!=='matrix-next') return send({},403)
        return send(await app.event({phone:'+12025550130',text:body.text,event_id:crypto.randomUUID(),timestamp:new Date().toISOString()}))
      }
      const result=await app[path](body)
      if(path==='event') console.info(JSON.stringify({operation:path,phase:result.phase || result.stage,ignored:!!result.ignored,duplicate:!!result.duplicate,cms:result.cms}))
      send(result)
    } catch (e) {
      console.error(JSON.stringify({operation:'request',reason:['identity','recipient','unverified','event','stock','confirmation'].includes(e.message)?e.message:e.code || e.name}))
      send({ error: 'Unable to verify request or process event' }, 422)
    }
  })
  .listen(5680, '0.0.0.0')

// Only this port may be forwarded. No generic proxy or dashboard access.
const salesApi=require('./sales-api')
http
  .createServer(async (req, res) => {
    const { action, allowed: legacy } = salesApi.quoteRoute(
      req.method, req.url, req.headers['x-kipps-secret'], env.SALES_HEADER_HASH,
    )
    const sales = req.url === '/webhook/sales' && env.STAGED_SALES !== 'true' && !env.SALES_HEADER_HASH
    if (action && !legacy)
      console.info(JSON.stringify({operation:action,status:'REJECTED'}))
    if (req.method !== 'POST' || (!legacy && !sales && req.url !== '/webhook/matrix-inbound') || !req.headers['x-kipps-secret']) {
      res.writeHead(403)
      return res.end()
    }
    try {
      const parts = []
      let bytes = 0
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > 16000) {
          res.writeHead(413)
          return res.end()
        }
        parts.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(parts).toString())
      if(legacy){
        const result=action?getEngine().quoteAction(action,body):getEngine().calculateSales(body)
        console.info(JSON.stringify({operation:action||'sales',status:result.status}))
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
        return res.end(JSON.stringify(result))
      }
      if (!sales && (env.SYNC_CMS !== 'true' || !env.TEST_PHONE || typeof body.text !== 'string')) {
        res.writeHead(403)
        return res.end()
      }
      const upstream = await fetch('http://n8n:5678' + req.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-Kipps-Secret': req.headers['x-kipps-secret'] },
        body: JSON.stringify(sales ? { product: body.product, quantity: body.quantity, billing: body.billing } : { text: body.text, phone:body.phone, event_id:body.event_id, timestamp:body.timestamp, details:body.details }),
        signal: AbortSignal.timeout(45000),
      })
      res.writeHead(upstream.status, { 'content-type': 'application/json' })
      res.end(upstream.ok ? await upstream.text() : '{}')
    } catch {
      if (action) console.info(JSON.stringify({operation:action,status:'REQUEST_ERROR'}))
      res.writeHead(400)
      res.end()
    }
  })
  .listen(5681, '0.0.0.0')
