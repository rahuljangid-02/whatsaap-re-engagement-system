const fs = require('node:fs'),
  { DatabaseSync } = require('node:sqlite')
const { deliveryStatus, reminderState } = require('./observer')
const growth = require('./growth')
const conversation = require('./conversation')
const voice = require('./voice')
const { parse, respond, price, quote, draft, interpret } = require('./dialog')
const { normalize, connect, retailerProfile, timestamp } = require('./kipps')
const uuid = () => crypto.randomUUID(),
  iso = (t) => (t ? new Date(t).toISOString() : null)
const terminal = (s) => ['ORDER_CONFIRMED', 'LOST'].includes(s.stage)
function csv(path) {
  const [header, ...rows] = fs
    .readFileSync(path, 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.split(',').map((x) => x.trim().replace(/^"|"$/g, '')))
  return rows.map((row) => Object.fromEntries(header.map((k, i) => [k, row[i]])))
}
function build(path, dir, env, call, clock = Date.now) {
  const db = new DatabaseSync(path)
  db.exec(fs.readFileSync(__dirname + '/schema.sql', 'utf8'))
  const run = (sql, ...a) => db.prepare(sql).run(...a),
    all = (sql, ...a) => db.prepare(sql).all(...a),
    one = (sql, ...a) => db.prepare(sql).get(...a)
  const products = csv(dir + '/products.csv')
  const inventory = csv(dir + '/inventory.csv')
  for (const rows of [products, inventory]) {
    if (new Set(rows.map(p => p.product_id)).size !== rows.length) throw Error('ambiguous catalog')
  }
  for (const p of inventory) {
    if (!/^\d+$/.test(p.available_stock) || !Number.isSafeInteger(+p.available_stock)) throw Error('inventory')
    run('INSERT OR IGNORE INTO inventory VALUES (?,?)', p.product_id, Number(p.available_stock))
  }
  const stock = (p) => one('SELECT stock FROM inventory WHERE product=?', p)?.stock ?? 0
  const active = (phone) =>
    JSON.parse(one('SELECT state FROM journeys WHERE active=1 AND phone=?', phone)?.state || 'null')
  const save = (s) => {
    growth.memory(s, all, one, run, delays, env)
    run(
      'INSERT INTO journeys VALUES(?,?,1,?,1) ON CONFLICT(id) DO UPDATE SET state=excluded.state,dirty=1',
      s.id,
      s.phone,
      JSON.stringify(s),
    )
  }
  const record = (id, s, kind, data) =>
    run('INSERT INTO events VALUES(?,?,?,?,?)', id, s.id, clock(), kind, JSON.stringify(data))
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      let result = fn()
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  const ai = require('./ai').classifier(call, clock),
    cms = connect(call, env)
  const native = env.REMINDER_OWNER === 'kipps'
  const everyone =
    env.AGENT_SCOPE === 'all' &&
    env.SYNC_CMS === 'true' &&
    !!env.AGENT_ID &&
    Number.isFinite(Date.parse(env.GROWTH_START))
  const live = env.REMINDER_OWNER === 'n8n' && env.LIVE_SEND === 'true',
    sync = env.SYNC_CMS === 'true'
  const delays = {
    INCOMPLETE: 30,
    PRICE: 30,
    QUOTE: 120,
    PRICE_HIGH: 120,
    DISCOUNT: 120,
    PENDING: 240,
    SECOND: 720,
    DELIVERY: 120,
    STOCK: 30,
    REPEAT: 43200,
    ...(env.MODE === 'demo'
      ? {
          INCOMPLETE: 1,
          PRICE: 1,
          QUOTE: 2,
          PRICE_HIGH: 2,
          DISCOUNT: 2,
          PENDING: 3,
          SECOND: 2,
          STOCK: 1,
          REPEAT: 5,
          DELIVERY: 2,
        }
      : {}),
    ...JSON.parse(env.DELAY_MINUTES || '{}'),
  }
  const schedule = (s) => {
    s.due = null
    if (s.quote && s.phase && sync && s.sentQuote!==s.quote.id) return
    if(s.conversationClosed || s.selecting || s.voice || (s.details && !s.pid)) return
    if (s.phase && sync && !s.replyAt && !s.count) return
    if (!s.consent || terminal(s) || s.approval || s.manual || !s.reason || s.count >= 2) return
    if (
      (s.reason === 'STOCK' && (!s.restock || !s.inStockAt)) ||
      (s.reason === 'REPEAT' && !s.reorder) ||
      s.status === 'DELIVERY_FAILED'
    )
      return
    const anchor = s.reason === 'STOCK' ? s.inStockAt :
      s.observed ? s.replyAt : Math.max(s.inbound, s.quote?.created || 0, s.replyAt || 0)
    if (!s.count && !anchor && s.reason !== 'CALLBACK') return
    const minutes = delays[s.count ? 'SECOND' : s.reason]
    if ((s.count || s.reason !== 'CALLBACK') && !(Number.isFinite(minutes) && minutes > 0)) return
    s.due = s.count
      ? s.lastFollow + minutes * 60000
      : s.reason === 'CALLBACK'
        ? s.pause
        : anchor + minutes * 60000
    if (s.reason !== 'CALLBACK' && !s.count) s.due = growth.atPreferred(s.due, s.contactTime)
    if (!Number.isFinite(s.due) || !Number.isFinite(new Date(s.due).getTime())) s.due = null
    if (s.quote && s.due >= s.quote.expires) s.due = null
    if (s.due && !s.count && s.status === 'NOT_REQUIRED') s.status = 'FOLLOWUP_SCHEDULED'
  }
  const eligible = (s, t) => {
    const hour = new Date(t + 19800000).getUTCHours()
    return !!(
      s.due &&
      t >= s.due &&
      s.consent &&
      !terminal(s) &&
      !s.approval &&
      !s.manual &&
      s.count < 2 &&
      hour >= +env.QUIET_END &&
      hour < +env.QUIET_START &&
      (!s.quote || s.quote.expires > t) &&
      (!s.pid || stock(s.pid) >= Math.max(s.qty, +products.find((p) => p.product_id === s.pid).min_order_qty))
    )
  }
  async function flush(s) {
    if (!sync) return 'DISABLED'
    try {
      const info = await cms.sync(s)
      run(
        'UPDATE journeys SET dirty=? WHERE id=? AND state=?',
        info.missing.length ? 1 : 0,
        s.id,
        JSON.stringify(s),
      )
      return info.missing.length ? 'PARTIAL' : 'VERIFIED'
    } catch (e) {
      return 'PENDING'
    }
  }
  const duplicate = (id) => JSON.parse(one('SELECT data FROM events WHERE id=?', id)?.data || 'null')?.reply
  function finalize(s, now, at) {
    if (s.order || !s.quote || s.offer) throw Error('confirmation')
    const q = s.quote
    if (
      q.product !== s.pid ||
      q.qty !== s.qty ||
      q.expires <= now ||
      !run('UPDATE inventory SET stock=stock-? WHERE product=? AND stock>=?', s.qty, s.pid, s.qty).changes
    )
      throw Error('stock')
    s.order = uuid()
    const recovered = !!one(
      "SELECT id FROM attempts WHERE journey=? AND status='ACCEPTED' AND responded=1 AND at>=? AND at<?",
      s.id,
      now - Number(env.ATTRIBUTION_HOURS || 168) * 3600000,
      at,
    )
    s.revenue = recovered ? q.total : 0
    s.source = recovered ? 'WHATSAPP_RECOVERY' : 'DIRECT'
    run('INSERT INTO orders VALUES(?,?,?,?,?,?)', s.order, s.id, q.id, q.total, +recovered, now)
    s.stage = 'ORDER_CONFIRMED'
    s.status = recovered ? 'RECOVERED' : 'STOPPED'
    return ['Order confirmed', 'ऑर्डर पक्का', 'Order pakka'][s.lang] + ' ' + s.order + ' · INR ' + q.total / 100
  }
  async function ingest(body, verified = false) {
    // Neither a sales payload nor a text match against a fixed phone identifies the caller.
    if (sync && !verified && !body.phone) throw Error('identity')
    const phone = normalize(body.phone),
      original = body.text?.trim(),
      at = timestamp(body.timestamp),
      now = clock()
    let text = original
    if (
      !text ||
      text.length > 1200 ||
      typeof body.event_id !== 'string' ||
      !body.event_id ||
      body.event_id.length > 180 ||
      !Number.isFinite(at) ||
      at > now + 30000
    )
      throw Error('event')
    const observed = verified && everyone && body.observed === true && at >= Date.parse(env.GROWTH_START)
    if ((sync || live) && !observed && (!env.TEST_PHONE || phone !== normalize(env.TEST_PHONE)))
      throw Error('recipient')
    const eid = phone + '|' + body.event_id
    const prior = duplicate(eid)
    if (prior) return { ...prior, duplicate: true }
    let history
    if ((sync || live) && !verified) {
      history=await cms.history(phone)
      const latest = history.at(-1)
      if (latest.manual || latest.text !== text || latest.at !== at || latest.id !== body.event_id)
        throw Error('unverified')
      body.profileName = latest.name
    }
    let s = active(phone)
    if (s && at <= s.inbound) return { ignored: true }
    if (sync && now - at > 300000 && !['STOP', 'DECLINE'].includes(parse(text, products).intent))
      return { ignored: true }
    const staged = env.STAGED_SALES === 'true' && !observed && !s?.observed
    if (staged) text=conversation.materialText(text,products)
    const x = interpret(text, products, s, observed ? body.context : staged ? 'chat' : s?.count ? 'actions' : null)
    if (staged && s?.phase==='QUOTE_SAVED' && s.quote && sync && !['STOP','DECLINE'].includes(x.intent)) {
      history??=await cms.history(phone)
      const index=history.findIndex(m=>m.id===body.event_id)
      const prev=index>0?history[index-1]:null
      if(prev?.id===s.inboundId && prev.replyText?.includes(s.quote.id) && !prev.manual && !prev.failed &&
          ['sent','delivered','read'].includes(String(prev.delivery).toLowerCase())) {
        s.sentQuote=s.quote.id
        s.stage=s.phase='QUOTATION_SENT'
      }
    }
    if (staged) {
      if(/\b(chaiye|chahiye|mujhe|bhejdo|bhej do|haan|nahi|kya|batao|kitna|karna|karo|hai|tha|ki quotation)\b/i.test(text))x.lang=2
      else if(/\b(i|my|please|could|would|what|where|which|want|need|send|show|previous|last|about|how|can|give|english|thank|personal)\b/i.test(text))x.lang=0
      if(conversation.greeting.test(text))x.intent='GREETING'
      if(/^no (?:more )?(?:reminders?|follow[- ]?ups?)[.!]?$/i.test(text))x.intent='NO_REMINDERS'
      if(/^close enquiry$/i.test(text))x.intent='DECLINE'
      if(/^cancel (my )?call(back)?$/i.test(text))x.intent='CALLBACK_CANCEL'
      const qty = text.match(/(?:^|\s)(\d+)\s*(?:bags?|kg|boxes|litres?|pieces?|tons?|blocks?)\b/i)
      if (s?.phase && /^(edit|change quantity)$/i.test(text)) x.qty=0
      const spokenQty = s?.missing?.[0]==='quantity' && text.match(/^(?:ok(?:ay|ie+)?\s+)?(\d{1,5})\s+order\s+(?:krdi|kar do|kardo|kro|karo)[.!]?$/i)
      if(spokenQty) {
        x.qty=Number(spokenQty[1])
        x.intent='QUOTE_REQUEST'
      } else if (qty && !['STOP','DECLINE','HUMAN','LATER'].includes(x.intent)) {
        x.qty=Number(qty[1])
        x.intent='ENQUIRY'
      } else if (s?.phase && !/^\d+$/.test(text) && !x.product && x.intent!=='CHANGE') x.qty=0
      else if (s?.missing?.[0]!=='quantity' && s?.phase && /^\d+$/.test(text)) x.qty=0
      if(!x.product&&!s?.pid)x.qty=0
      if(!qty && /(?:pin(?:code)?|address|gstin|alternate)\s*[:=]/i.test(text))x.qty=0
    }
    if (observed && x.intent === 'GREETING' && !s) return { ignored: true }
    if (
      observed &&
      x.intent === 'UNKNOWN' &&
      !s &&
      !x.product &&
      !/same as last|repeat order|usual product/i.test(text)
    )
      return { ignored: true }
    const requestedOrder = observed && x.intent === 'CONFIRM'
    if (requestedOrder) x.intent = 'HUMAN'
    if (s?.takeover && !['STOP', 'DECLINE'].includes(x.intent)) return { ignored: true }
    let profile
    if (sync) {
      try {
        profile = await cms.lookup(phone)
      } catch (error) {
        // Keep the retryable local journey during an outage. Never guess between contacts.
        if (
          ['identity', 'ambiguous'].includes(error.message) ||
          (!s && !['STOP', 'DECLINE'].includes(x.intent))
        )
          throw error
      }
      if (profile?.custom_fields?.reengagement_status === 'OPT_OUT') {
        if (s && s.status !== 'OPT_OUT') {
          s.status = 'OPT_OUT'
          s.consent = s.restock = s.reorder = false
          s.due = null
          if (!s.order) s.stage = 'LOST'
          if (s.approval) run("UPDATE approvals SET status='CANCELLED' WHERE id=?", s.approval)
          s.approval = null
          save(s)
        }
        return { status: 'OPT_OUT' }
      }
    }
    const fields = profile?.custom_fields || {}
    const repeatRequest = /same as last|repeat order|usual product/i.test(text)
    if (!x.product && repeatRequest) {
      x.product = products.find(
        (p) => p.product_name === fields.preferred_product || p.product_name === s?.profile?.preferred,
      )
      if (x.product) x.intent = 'ENQUIRY'
    }
    if (
      observed &&
      !s &&
      !repeatRequest &&
      ['NEW_LEAD', 'QUALIFIED', 'QUOTATION_SENT', 'NEGOTIATING', 'FOLLOW_UP_PENDING'].includes(
        fields.sales_stage,
      ) &&
      !fields.order_id
    ) {
      const saved = products.find(
        (p) => p.product_name === fields.product_required || p.product_id === fields.product_required,
      )
      const qty = Number(fields.required_quantity)
      if (saved && !x.product) {
        x.product = saved
        if (!x.qty && Number.isSafeInteger(qty) && qty > 0 && qty <= 1000000) x.qty = qty
      }
    }
    if (!staged && x.intent === 'UNKNOWN' && env.USE_AI === 'true') {
      const a = await ai({
        text,
        product: s?.product,
        stage: s?.stage,
        quantity: s?.qty,
        quote: s?.quote?.total,
        objection: s?.reason,
        attempts: s?.tries,
        prior: s?.message,
        priority: s?.priority,
        followups: s?.count,
      })
      if (a) x.intent = a.intent
    }
    if (s?.status === 'OPT_OUT') return { status: 'OPT_OUT' }
    const memory=staged?conversation.get_previous_enquiries(all,phone):null
    if(staged && !s?.pid)memory.hints=s?.hints || conversation.mentions((history||[]).filter(m=>m.at<at),products,fields,now)
    if(staged && s && x.lang!=null)s.lang=x.lang
    // A bare answer only applies to the last delivered permission question.
    if(staged && s?.permissionPrompt && !s.selecting && !s.confirmQty){
      const priorTurn=history?.find(m=>m.id===s.inboundId)
      const asked=require('./journey').copy(s,'whatsapp_consent')
      const visible=!(sync||live) || (priorTurn && !priorTurn.manual && !priorTurn.failed &&
        history[history.length-2]===priorTurn && priorTurn.replyText?.trim().endsWith(s.permissionText||asked))
      if(visible && /^(yes|yes please|haan?|han|ji haan|हाँ|हां)[.! ]*$/i.test(text))x.intent='ALLOW_REMINDERS'
      if(visible && /^(no|no thanks|nope|nahi|नहीं)[.! ]*$/i.test(text))x.intent='NO_REMINDERS'
    }
    const context=staged?conversation.plan(memory,s,x,text,products,now):{}
    if (s && terminal(s) && !x.product && x.intent !== 'STOP' && !context.reply)
      return { stage: s.stage, order_id: s.order, message: s.reply }
    if (x.intent === 'LATER') x.callback = growth.callback(text, at)
    const old = s
    if (sync && !['STOP', 'DECLINE'].includes(x.intent) && s && fields.enquiry_id === s.id &&
        !terminal(s) && (fields.order_id || ['LOST', 'ORDER_CONFIRMED'].includes(fields.sales_stage) ||
          ['STOPPED', 'RECOVERED'].includes(fields.reengagement_status))) {
      s.manual = true
      s.due = null
      save(s)
      return { ignored: true }
    }
    if (observed && !['STOP', 'DECLINE'].includes(x.intent)) {
      if (fields.sales_stage === 'APPROVAL_PENDING' && !s?.approval && x.intent !== 'HUMAN') x.intent = 'HUMAN'
      if ((fields.order_id || ['LOST', 'ORDER_CONFIRMED'].includes(fields.sales_stage)) && !x.product)
        return { ignored: true }
    }
    if (s && terminal(s) && x.intent === 'STOP') s.reorder = false
    if (staged && s?.approval && !['STOP','DECLINE'].includes(x.intent)) return {stage:s.stage,message:s.reply}
    const fresh = !s || !!context.resume || (!context.reply && (terminal(s) || (x.product && s.pid && s.pid !== x.product.product_id)))
    if (fresh)
      s = {
        id: uuid(),
        phone,
        stage: 'NEW_LEAD',
        contactTime:old?.contactTime,languageKnown:old?.languageKnown,remindersDeclined:old?.remindersDeclined,
        details: staged ? {business_name:old?.details?.business_name,contact_name:old?.details?.contact_name} : undefined,
        lang: old?.lang ?? 0,
        consent: old?.consent || false,
        qty: 0,
        tries: 0,
        count: 0,
        name: old?.name || '',
        city: old?.city || '',
        status: 'NOT_REQUIRED',
      }
    if(context.resume){
      s=context.resume
      s.details={...s.details,contact_name:s.details?.contact_name||old?.details?.contact_name,business_name:s.details?.business_name||old?.details?.business_name}
      s.lang=old.lang
      s.contactTime=old.contactTime
      s.consent=old.consent
      s.remindersDeclined=old.remindersDeclined
      s.review=null
      s.queued=false
    }
    const p = context.reply ? products.find(p=>p.product_id===s.pid) : x.product || products.find((p) => p.product_id === s.pid)
    const result = tx(() => {
      if (fresh && old) {
        run("UPDATE journeys SET active=0,state=json_set(state,'$.due',NULL) WHERE id=?",old.id)
        if (old.approval) run("UPDATE approvals SET status='SUPERSEDED' WHERE id=?", old.approval)
      }
      if(staged){
        if(context.resume)run('UPDATE journeys SET active=1 WHERE id=? AND phone=?',s.id,phone)
        if(context.more?.length && /\b(?:quote|quotation)\b|कोटेशन/i.test(text))s.wantQuote=true
        conversation.park(run,memory,s,context.more,now)
        s.hints=!s.pid && !x.product && !context.closed ? memory.hints : undefined
        s.confirmQty=context.confirmQty
        s.selecting=context.selecting
        s.conversationClosed=!!context.closed
        if(context.reply){x.qty=0; if(!context.keepReview)s.review=null; if(!context.keepReview)s.reason=null;s.status=terminal(s)?s.status:'NOT_REQUIRED'}
        if(context.voice!==undefined){
          s.voice=context.voice
          s.voiceRequest=Number.isFinite(s.voice)?uuid():null
          s.voiceInbound=body.event_id
          s.voiceDispatch=null
        } else if(s.voice && s.voiceInbound!==body.event_id){
          s.voice=s.voiceRequest=null
        }
        if(['STOP','DECLINE'].includes(x.intent)||context.closed||(x.intent==='LATER' && !context.voice)){s.voice=null;s.voiceRequest=null}
      }
      if (s.status === 'DELIVERY_FAILED') s.status = 'NOT_REQUIRED'
      if (s.count && !['STOP', 'DECLINE'].includes(x.intent)) {
        run("UPDATE attempts SET responded=1 WHERE journey=? AND status='ACCEPTED' AND at<?", s.id, at)
        s.status = 'CUSTOMER_RESPONDED'
      }
      if (
        !s.approval &&
        x.qty &&
        (['ENQUIRY', 'PRICE', 'QUOTE_REQUEST'].includes(x.intent) ||
          (fresh &&
            x.product &&
            ['PRICE_HIGH', 'DISCOUNT', 'LOWER', 'DELIVERY', 'PENDING'].includes(x.intent))) &&
        x.qty !== s.qty
      ) {
        s.review = null
        s.reviewRate = null
        s.qty = x.qty
        s.quote = null
        s.offer = null
        s.tries = 0
        s.offered = 0
      }
      if (p) Object.assign(s, { pid: p.product_id, product: p.product_name, unit: p.unit })
      if (typeof body.consent === 'boolean' && ((!live && !sync) || body.consent === false))
        s.consent = body.consent
      if (
        (sync || live) &&
        env.TEST_PHONE &&
        phone === normalize(env.TEST_PHONE) &&
        !staged && env.TEST_CONSENT === 'true' &&
        old?.consent !== false &&
        body.consent !== false
      )
        s.consent = true
      if (sync && fields.whatsapp_consent != null) s.consent = growth.yes(fields.whatsapp_consent)
      // A negative signal wins even if the stored CMS opt-in is older.
      if (body.consent === false || (observed && !growth.yes(fields.whatsapp_consent))) s.consent = false
      if(staged){
        s.requireReceipt=sync || live
        if(x.intent==='NO_REMINDERS'){s.remindersDeclined=s.permissionAsked=true;s.reorder=s.restock=false}
        if(s.remindersDeclined)s.consent=false
      }
      if (observed) s.observed = true
      if (fresh) s.reorder = old?.reorder
      if (!observed && !sync && typeof body.reorderConsent === 'boolean') s.reorder = body.reorderConsent
      for (const k of ['name', 'city']) if (typeof body[k] === 'string' && !sync) s[k] = body[k].slice(0, 80)
      if (observed && x.intent === 'GREETING' && s.reason === 'CALLBACK') x.intent = 'LATER'
      if (sync && profile !== undefined) Object.assign(s, retailerProfile(profile))
      if (sync) s.greeting = String(body.profileName || profile?.first_name || s.greeting || '').slice(0, 60)
      if (x.lang != null) s.languageKnown = true
      s.decision = null
      Object.assign(s, {
        lang: x.lang ?? s.lang,
        episode: eid,
        inbound: at,
        inboundId: body.event_id,
        replyAt: null,
        activity: now,
        intent: x.intent,
        message: original,
        count: 0,
        due: null,
        strategy: null,
        manual: body.manual === true,
        priority: s.qty >= 100 ? 'High' : 'Medium',
      })
      growth.preferences(s, text, fields)
      if (!s.consent && sync && fields.whatsapp_consent === false) s.reorder = s.restock = false
      if (s.reason === 'STOCK' && x.qty) s.inStockAt = null
      const ops = {
        escalate() {
          s.awaitingOrder = !!(requestedOrder && s.quote && !s.offer && s.quote.expires > now)
          s.approval = uuid()
          s.stage = 'APPROVAL_PENDING'
          s.status = 'ESCALATED'
          run(
            "INSERT INTO approvals VALUES(?,?,?,'PENDING',?)",
            s.approval,
            s.id,
            now,
            JSON.stringify({
              product: s.product,
              qty: s.qty,
              request: s.requested,
              offer: s.offer,
              ending: phone.slice(-4),
              confirmation: s.awaitingOrder ? s.quote.total : null,
              reference: s.awaitingOrder ? s.quote.id : null,
              floor: p ? price(p, s.qty).floor : null,
              base: p ? price(p, s.qty).base : null,
            }),
          )
          return ['Sent for wholesaler review.', 'मालिक की मंजूरी बाकी है।', 'Wholesaler approval pending.'][
            s.lang
          ]
        },
        order() {
          return finalize(s, now, at)
        },
      }
      const previous = s.quote?.id
      // Polling observes Kipps. Do not manufacture a second sales conversation.
      if (observed && !s.approval && !s.order && !terminal(s) &&
          (['PRICE','INFO','QUOTE_REQUEST','ENQUIRY'].includes(x.intent) ||
           (!s.quote && p && !['STOP','DECLINE','HUMAN','LATER','GREETING','CHANGE','INVALID_QUANTITY'].includes(x.intent)))) {
        s.quote = s.review = s.offer = s.estimate = null
        s.stage = p ? 'QUALIFIED' : 'NEW_LEAD'
        s.verification = 'UNVERIFIED'
        s.reason = ['PRICE_HIGH','DISCOUNT','PENDING','DELIVERY'].includes(x.intent) ? x.intent : p && s.qty ? 'QUOTE' : 'INCOMPLETE'
        s.replyOutcome = 'WAITING'
        s.reply = ''
      } else s.reply = context.reply || (staged
        ? require('./journey').processTurn(s,x,p,stock(s.pid || ''),now,ops,{...body,text},profile)
        : respond(s, x, p, stock(s.pid || ''), now, ops))

      if(staged)s.permissionPrompt=false
      if (staged && !context.reply && s.phase && !s.manual && !s.approval && !terminal(s)) {
        if (body.consent===false || String(fields.whatsapp_consent)==='false') s.permissionAsked=true
        if (!s.consent && !s.remindersDeclined && !s.permissionAsked && ['ESTIMATE','QUOTE_SAVED'].includes(s.phase)) {
          if(s.phase==='ESTIMATE')s.reply=s.reply.replace(/Would you like a written quotation\?|Quotation chahiye\?|कोटेशन चाहिए\?/i,'Written quote · Change quantity')
          s.permissionText=require('./journey').copy(s,'whatsapp_consent')
          s.reply+='\n\n'+s.permissionText
          s.permissionPrompt=s.permissionAsked=true
        }
        if(s.phase==='ORDER_PENDING') s.reason=null
        if(!s.consent && s.status==='FOLLOWUP_SCHEDULED') s.status='NOT_REQUIRED'
      }
      if (!context.reply && s.reason === 'STOCK' && !s.restock)
        s.reply +=
          ' ' +
          [
            'Reply “Notify me when available” for a stock alert.',
            'स्टॉक आने पर बताएं लिखें।',
            'Stock aaye to batana likhein.',
          ][s.lang]
      if (s.reason === 'STOCK' && s.restock)
        s.reply = [
          'Restock preference saved.',
          'स्टॉक सूचना की पसंद सहेजी गई।',
          'Stock preference save ho gayi.',
        ][s.lang]
      if (s.intent === 'STOP') s.reorder = s.restock = false
      if (s.quote && s.quote.id !== previous) {
        try {run('INSERT INTO quotes VALUES(?,?,?)', s.quote.id,s.id,JSON.stringify(s.quote))}
        catch(error){
          if(!staged)throw error
          s.phase='QUOTATION_FAILED'
          s.stage='QUALIFIED'
          s.quote=s.review=null
          s.reason='INCOMPLETE'
          s.question=require('./journey').copy(s,'quote_failure')
          s.reply=[s.question,conversation.describe(s,now),s.details.destination_city||s.city].filter(Boolean).join('\n')
        }
      }
      if(staged){
        if(context.more?.length)s.reply+='\n'+require('./journey').copy(s,'also',{items:context.more.map(t=>t.product.product_name).join(', ')})
        s.lastQuestion=s.confirmQty?'CONFIRM_QUANTITY':s.selecting?'SELECT_PRODUCT':s.conversationClosed?'CLOSED':s.missing?.[0]||s.phase||s.stage
      }
      if (!context.reply && s.stage === 'NEGOTIATING') s.status = 'NEGOTIATING'
      else if (s.status === 'NEGOTIATING') s.status = 'NOT_REQUIRED'
      if (['STOP', 'DECLINE'].includes(x.intent) && s.approval) {
        run("UPDATE approvals SET status='CANCELLED' WHERE id=?", s.approval)
        s.approval = null
      }
      schedule(s)
      save(s)
      const reply = {
        ...(staged?{choices:conversation.choices(s,products),selecting:s.selecting,question:s.lastQuestion,conversationClosed:s.conversationClosed,
          otherItems:conversation.get_previous_enquiries(all,phone).items.filter(t=>t.id!==s.id).map(t=>t.product),
          permissionRequested:!!(s.permissionPrompt&&!s.consent&&!s.conversationClosed&&!terminal(s)&&fields.whatsapp_consent!==false && body.consent!==false)}:{}),
        phase: s.phase, missing:s.missing,
        message: s.reply,
        enquiry_id: s.id,
        quotation_id: s.observed ? undefined : s.quote?.id,
        amount: s.quote?.total / 100 || undefined,
        order_id: s.order,
        stage: s.stage,
        status: s.status,
        strategy: s.strategy,
        next: iso(s.due),
      }
      record(eid, s, 'INBOUND', { text, reply, discount: x.discount, offer: s.offer, at })
      return reply
    })
    result.cms = await flush(s)
    return result
  }
  let lastSync = 0,
    busy = false,
    templateCheck = 0
  const templateStatus = { approved: null, checked: null }
  const polling = { checked: null, state: sync ? 'waiting' : 'off' }
  async function tick() {
    const now = clock(),
      out = []
    if (everyone && now >= templateCheck) {
      templateCheck = now + 300000
      void cms
        .templates()
        .then((rows) => {
          templateStatus.approved = rows.length
        })
        .catch(() => {
          templateStatus.approved = null
        })
        .finally(() => {
          templateStatus.checked = iso(clock())
        })
    }
    if (
      !everyone &&
      sync &&
      env.TEST_PHONE &&
      env.AGENT_ID &&
      (active(normalize(env.TEST_PHONE)) || env.POLL_AFTER)
    ) {
      try {
        const phone = normalize(env.TEST_PHONE),
          messages = await cms.history(phone),
          s = active(phone)
        polling.state = messages.at(-1).manual ? 'manual' : 'connected'
        polling.checked = iso(clock())
        const since = s?.inbound || Date.parse(env.POLL_AFTER)
        const lastSeen = messages.at(-1)
        Object.assign(polling, {
          lastInbound: iso(lastSeen.at),
          lastReply: iso(lastSeen.lastReply),
          outbound: lastSeen.outbound,
          delivery: lastSeen.delivery,
        })
        polling.activity =
          lastSeen.at <= Date.parse(env.POLL_AFTER) && !s
            ? 'Waiting for a new customer message'
            : lastSeen.failed
              ? 'Agent response failed'
              : !lastSeen.outbound
                ? 'Waiting for the agent to reply'
                : lastSeen.outbound > 1
                  ? 'Additional outbound messages observed'
                  : 'One agent reply observed'
        if (s && lastSeen.id === s.inboundId && lastSeen.at === s.inbound && lastSeen.lastReply > s.inbound &&
            !s.count && lastSeen.lastReply !== s.replyAt && !terminal(s)) {
          if (s.phase==='QUOTE_SAVED' && s.quote && !lastSeen.failed && !lastSeen.manual &&
              lastSeen.replyText?.includes(s.quote.id) && ['sent','delivered','read'].includes(String(lastSeen.delivery).toLowerCase())) {
            s.sentQuote=s.quote.id
            s.phase=s.stage='QUOTATION_SENT'
          }
          s.replyAt = lastSeen.failed || lastSeen.manual ? null : lastSeen.lastReply
          schedule(s)
          save(s)
        }
        if (Number.isFinite(since))
          for (const last of messages.filter((m) => m.at > since)) {
            if (!last.id || !last.text) {
              polling.state = 'unreadable inbound'
              return { blocked: polling.state }
            }
            if (now - last.at > 300000 && !['STOP', 'DECLINE'].includes(parse(last.text, products).intent)) {
              polling.state = 'stale history'
              continue
            }
            if (last.manual && !['STOP', 'DECLINE'].includes(parse(last.text, products).intent))
              return { blocked: 'manual' }
            await ingest(
              {
                phone,
                text: last.text,
                timestamp: iso(last.at),
                event_id: last.id,
                manual: last.manual,
                profileName: last.name,
              },
              true,
            )
          }
      } catch (e) {
        polling.checked = iso(clock())
        polling.state = [
          'manual',
          'ambiguous',
          'different agent',
          'no conversation',
          'missing message',
          'awaiting first message',
        ].includes(e.message)
          ? e.message
          : 'conversation unavailable'
        return { blocked: polling.state }
      }
    }
    if (sync && now - lastSync >= 60000) {
      lastSync = now
      for (const row of all('SELECT state FROM journeys WHERE dirty=1 AND active=1 LIMIT 5'))
        await flush(JSON.parse(row.state))
    }
    for (const row of all('SELECT state FROM journeys WHERE active=1')) {
      const s = JSON.parse(row.state)
      if (
        sync &&
        (polling.state !== 'connected' ||
          (everyone ? !s.observed : !env.TEST_PHONE || s.phone !== normalize(env.TEST_PHONE)))
      )
        continue
      // Recover a missing timer only for a known open episode, using the original inbound time.
      if (
        !s.due &&
        s.episode &&
        s.inbound &&
        s.consent &&
        !s.manual &&
        !s.approval &&
        !s.order &&
        ['NEW_LEAD', 'QUALIFIED', 'QUOTATION_SENT', 'NEGOTIATING', 'FOLLOW_UP_PENDING'].includes(s.stage) &&
        ['FOLLOWUP_SCHEDULED', 'INACTIVE', 'NEGOTIATING', 'CUSTOMER_RESPONDED', 'FOLLOWUP_1_SENT'].includes(
          s.status,
        ) &&
        s.reason &&
        s.reason !== 'CALLBACK' &&
        s.count < 2 &&
        (!s.count || s.lastFollow) &&
        (!s.quote || s.quote.expires > now)
      ) {
        schedule(s)
        if (s.due) save(s)
      }
      if (
        s.stage === 'ORDER_CONFIRMED' &&
        s.consent &&
        s.reorder &&
        s.profile?.next &&
        env.REORDER_OPT_IN === 'true' &&
        now >= s.profile.next
      ) {
        if (sync) {
          try {
            const f = (await cms.lookup(s.phone))?.custom_fields,
              latest = await cms.latest(s.phone)
            if (
              !growth.yes(f?.reorder_consent) ||
              !growth.yes(f.whatsapp_consent) ||
              f.order_id !== s.order ||
              latest.manual ||
              latest.at !== s.inbound ||
              f.reengagement_status === 'OPT_OUT'
            )
              continue
          } catch {
            continue
          }
        }
        tx(() => {
          run('UPDATE journeys SET active=0 WHERE id=?', s.id)
          const repeat = {
            id: uuid(),
            phone: s.phone,
            name: s.name,
            city: s.city,
            lang: s.lang,
            consent: true,
            reorder: true,
            observed: s.observed,
            contactTime: s.contactTime,
            stage: 'QUALIFIED',
            status: 'FOLLOWUP_SCHEDULED',
            qty: 0,
            pid: s.pid,
            product: s.product,
            unit: s.unit,
            tries: 0,
            count: 0,
            reason: 'REPEAT',
            episode: uuid(),
            inbound: s.inbound,
            inboundId: s.inboundId,
            activity: now,
            due: now,
            message: s.message,
            intent: 'REORDER_CHECK',
            priority: s.priority,
          }
          save(repeat)
          record(uuid(), repeat, 'REORDER_CHECK', { priorOrder: s.order })
        })
        continue
      }
      if (s.reason === 'STOCK' && s.restock && !s.inStockAt && stock(s.pid) >= s.qty) {
        s.inStockAt = now
        schedule(s)
        save(s)
        record(uuid(), s, 'RESTOCK_READY', { product: s.pid })
      }
      if (!s.due || now < s.due) continue
      if (s.quote && now >= s.quote.expires) {
        s.status = 'STOPPED'
        s.due = null
        save(s)
        continue
      }
      if (!s.abandoned) {
        s.abandoned = now
        s.drop = s.reason
        s.status = 'INACTIVE'
        save(s)
        record(uuid(), s, 'INACTIVE', { reason: s.reason })
      }
      if (!eligible(s, now)) continue
      const id = s.episode + '#' + (s.count + 1),
        d = draft(s)
      // A dry-run preview was never sent, so it must not block the live attempt.
      const prior = one('SELECT status FROM attempts WHERE id=?', id)
      if (prior && !(live && prior.status === 'PREVIEW')) continue
      if (live) {
        if (
          !sync ||
          // An observed reply permits a price-free follow-up, never a verified quote.
          (s.observed && (s.reason === 'QUOTE'
            ? env.OBSERVED_QUOTE_REMINDERS !== 'true' || s.replyOutcome !== 'OBSERVED' || !s.replyAt
            : s.verification === 'UNVERIFIED')) ||
          env.KIPPS_QUIET_DISABLED !== 'true' ||
          (!everyone && env.TEST_CONSENT !== 'true') ||
          !cms.configured(s, d) ||
          (await flush(s)) !== 'VERIFIED'
        )
          continue
        try {
          if (!(await cms.ready(s, d)) || !(await cms.check(s))) continue
        } catch {
          continue
        }
        const latest = active(s.phone)
        if (!latest || latest.episode !== s.episode || latest.count !== s.count ||
            !eligible(latest, clock())) continue
      }
      const claim = run(
        `INSERT INTO attempts VALUES(?,?,?,?,?,?,?,?,?,0)
         ON CONFLICT(id) DO UPDATE SET at=excluded.at, reason=excluded.reason,
           strategy=excluded.strategy, status=excluded.status, detail=excluded.detail
         WHERE attempts.status='PREVIEW' AND excluded.status='SENDING'`,
        id,
        s.id,
        s.phone,
        clock(),
        s.count + 1,
        s.reason,
        d.strategy,
        live ? 'SENDING' : 'PREVIEW',
        d.message,
      )
      if (!claim.changes) continue
      if (!live) {
        if(s.phase && !sync) {
          s.count++
          s.lastFollow=now
          schedule(s)
          save(s)
        }
        out.push(d)
        record(uuid(), s, 'PREVIEW', { strategy: d.strategy })
        continue
      }
      let receipt
      try {
        receipt = await cms.send(s, d)
      } catch {
        run("UPDATE attempts SET status='REVIEW' WHERE id=?", id)
        continue
      }
      tx(() => {
        run("UPDATE attempts SET status='ACCEPTED',detail=? WHERE id=?", JSON.stringify(receipt), id)
        run(
          'INSERT INTO receipts VALUES(?,?,?,?)',
          id,
          receipt.message_id,
          deliveryStatus(receipt.status),
          clock(),
        )
        s.count++
        s.lastFollow = s.activity = clock()
        s.status = reminderState(s.count, deliveryStatus(receipt.status))
        if(!s.phase) s.stage = 'FOLLOW_UP_PENDING'
        schedule(s)
        save(s)
        record(uuid(), s, 'OUTREACH', d)
      })
      await flush(s)
      out.push({ accepted: true })
    }
    return { processed: out.length, previews: live ? [] : out }
  }
  function stats() {
    const states = all('SELECT state FROM journeys').map((r) => JSON.parse(r.state)),
      current = all('SELECT state FROM journeys WHERE active=1').map((r) => JSON.parse(r.state))
    const abandoned = states.filter((s) => s.abandoned).length
    const a = one(
      "SELECT count(distinct journey) reached,count(distinct case when responded then journey end) returned,count(distinct phone) contacted,count(distinct case when responded then phone end) responded,count(case when n=1 then 1 end) first,count(case when n=2 then 1 end) second FROM attempts WHERE status='ACCEPTED'",
    )
    // Count attempts by strongest provider evidence, separately from queued timers.
    a.reminderLifecycle = Object.fromEntries(all(`
      SELECT CASE WHEN a.status='ACCEPTED' THEN coalesce(r.status,'ACCEPTED')
                  ELSE a.status END AS lifecycle, count(*) AS n
      FROM attempts a LEFT JOIN receipts r ON r.attempt=a.id GROUP BY lifecycle
    `).map(row => [row.lifecycle, row.n]))
    a.reminderLifecycle.SCHEDULED = current.filter(s => s.due &&
      !one('SELECT id FROM attempts WHERE id=?',s.episode+'#'+(s.count+1))).length
    a.reasons = {}
    a.catalog = products.map((p) => ({
      id: p.product_id,
      product: p.product_name,
      stock: stock(p.product_id),
      unit: p.unit,
    }))
    a.polling = polling
    a.templates = templateStatus
    a.inbox = inbox?.stats()
    a.reminderOwner = native ? 'kipps' : 'n8n'
    a.reminderBlocks = []
    if (sync) {
      if (polling.state !== 'connected') a.reminderBlocks.push(polling.state)
      if (!everyone && env.TEST_CONSENT !== 'true') a.reminderBlocks.push('consent missing')
      if (!native && env.KIPPS_QUIET_DISABLED !== 'true')
        a.reminderBlocks.push('Kipps quiet reminder setting unverified')
      if (
        !native &&
        !Object.values(JSON.parse(env.TEMPLATES || '{}')).some((t) => t.approved === true && t.name)
      )
        a.reminderBlocks.push('no approved templates configured')
    }
    a.pendingSync = one('SELECT COUNT(*) AS n FROM journeys WHERE active=1 AND dirty=1').n
    a.previews = all("SELECT detail FROM attempts WHERE status='PREVIEW' ORDER BY at DESC LIMIT 5").map(
      (r) => r.detail,
    )
    for (const s of states.filter((s) => s.abandoned)) {
      const reason = s.drop || s.reason || 'UNKNOWN'
      a.reasons[reason] = (a.reasons[reason] || 0) + 1
    }
    const o = one(
      'SELECT count(*) orders,count(case when recovered then 1 end) recovered,coalesce(sum(case when recovered then amount end),0)/100.0 revenue FROM orders',
    )
    return {
      ...a,
      ...o,
      callbacks: current.filter(s=>Number.isFinite(s.voice)&&!terminal(s)).map(s=>({
        id:s.id,request:s.voiceRequest,ending:s.phone.slice(-4),requested:iso(s.voice),
        product:s.product,status:voice.state(s,env,clock())
      })),
      simulator: env.COMPOSE_PROJECT_NAME==='matrix-next' && !sync && !live && env.MODE==='demo',
      documents: all("SELECT id FROM quotes WHERE json_extract(details, '$.document') IS NOT NULL ORDER BY rowid DESC LIMIT 25"),
      ...growth.insights(states, current, all, clock()),
      scope: everyone ? 'all' : 'test',
      retailers: current.length,
      active: current.filter((s) => !terminal(s)).length,
      abandoned,
      eligible: current.filter((s) => eligible(s, clock())).length,
      negotiations: current.filter((s) => s.stage === 'NEGOTIATING').length,
      approvals: all("SELECT * FROM approvals WHERE status='PENDING'"),
      recoveryRate: abandoned ? (100 * o.recovered) / abandoned : 0,
      responseRate: a.contacted ? (100 * a.responded) / a.contacted : 0,
      performance: all(
        'SELECT reason,strategy,status,count(*) n,sum(responded) replies FROM attempts GROUP BY 1,2,3',
      ),
      live,
      sync,
    }
  }
  async function callback({id,request}) {
    const row=one("SELECT state FROM journeys WHERE id=? AND active=1",id)
    if(!row)throw Error('unknown callback')
    const s=JSON.parse(row.state)
    const mark=status=>tx(()=>{
      if(!run("UPDATE journeys SET state=json_set(state,'$.voiceDispatch',?) WHERE id=? AND active=1 AND json_extract(state,'$.voiceRequest')=? AND json_extract(state,'$.voiceDispatch') IS ?",status,s.id,request,s.voiceDispatch||null).changes)throw Error('stale callback')
      record(uuid(),s,'VOICE',{request,status})
      s.voiceDispatch=status
    })
    return voice.dispatch(s,request,{env,cms,clock,mark})
  }
  async function decision(b) {
    if (b.action === 'stats') return stats()
    if (b.action === 'restock') {
      if (
        !products.some((p) => p.product_id === b.product) ||
        !Number.isSafeInteger(b.quantity) ||
        b.quantity < 1 ||
        b.quantity > 1000000 ||
        !/^receipt-[a-zA-Z0-9-]{6,60}$/.test(b.id)
      )
        throw Error('receipt')
      return tx(() => {
        const previous = one('SELECT data FROM events WHERE id=?', b.id)
        if (previous) {
          const item = JSON.parse(previous.data)
          if (item.quantity !== b.quantity || item.product !== b.product) throw Error('conflicting receipt')
        } else {
          run('UPDATE inventory SET stock=stock+? WHERE product=?', b.quantity, b.product)
          record(b.id, { id: b.product }, 'RESTOCK', b)
          for (const row of all(
            "SELECT state FROM journeys WHERE active=1 AND json_extract(state,'$.pid')=?",
            b.product,
          )) {
            const s = JSON.parse(row.state)
            if (
              s.reason !== 'STOCK' ||
              s.inStockAt ||
              !s.restock ||
              !s.consent ||
              s.qty > stock(s.pid) ||
              terminal(s)
            )
              continue
            s.inStockAt = clock()
            schedule(s)
            save(s)
            record(uuid(), s, 'RESTOCK_READY', { product: s.pid })
          }
        }
        return { stock: stock(b.product) }
      })
    }
    const a = one("SELECT * FROM approvals WHERE id=? AND status='PENDING'", b.id)
    if (!a || !['approve', 'reject', 'takeover', 'confirm'].includes(b.action)) throw Error('approval')
    const s = JSON.parse(one('SELECT state FROM journeys WHERE id=? AND active=1', a.journey).state)
    if (s.approval !== a.id) throw Error('stale')
    if (b.action === 'confirm') {
      if (
        !s.awaitingOrder ||
        s.manual ||
        parse(s.message, products).intent !== 'CONFIRM' ||
        s.quote?.id !== b.reference ||
        !s.observed
      )
        throw Error('confirmation')
      const latest = await cms.latest(s.phone),
        f = (await cms.lookup(s.phone))?.custom_fields
      if (
        latest.manual ||
        latest.id !== s.inboundId ||
        latest.at !== s.inbound ||
        latest.text !== s.message ||
        f?.enquiry_id !== s.id ||
        f.order_id ||
        f.reengagement_status === 'OPT_OUT' ||
        ['LOST', 'ORDER_CONFIRMED'].includes(f.sales_stage)
      )
        throw Error('stale')
    }
    tx(() => {
      s.decision = b.action
      if (b.action === 'confirm') {
        s.reply = finalize(s, clock(), s.inbound)
      } else if (b.action === 'takeover') {
        s.manual = s.takeover = true
        s.stage = 'QUALIFIED'
        s.offer = null
        s.quote = null
        s.reply = 'Assigned to staff. Local reminders are paused.'
      } else if (b.action === 'approve') {
        const p = products.find((p) => p.product_id === s.pid)
        if (!p) throw Error('product')
        const { floor, base } = price(p, s.qty)
        if (
          !s.qty ||
          s.qty < +p.min_order_qty ||
          s.qty > stock(s.pid) ||
          !Number.isInteger(b.unitPaise) ||
          b.unitPaise < floor ||
          b.unitPaise > base
        )
          throw Error('policy')
        if(s.details) {
          s.reviewRate=b.unitPaise
          s.quote=s.offer=s.review=s.approval=null
          s.reply=require('./journey').processTurn(s,{intent:'REVIEW'},p,stock(s.pid),clock(),{},{text:'review'})
        } else {
          s.reply = quote(s, p, stock(s.pid), clock(), b.unitPaise)
          run('INSERT INTO quotes VALUES(?,?,?)', s.quote.id, s.id, JSON.stringify(s.quote))
        }
      } else {
        s.stage = 'QUALIFIED'
        s.offer = null
        s.reply = 'Special pricing declined. Please request a fresh quote.'
        s.quote = null
      }
      s.approval = null
      s.awaitingOrder = false
      if (!s.order) s.status = 'STOPPED'
      s.activity = clock()
      s.due = null
      run('UPDATE approvals SET status=? WHERE id=?', b.action, a.id)
      save(s)
      record(uuid(), s, 'DECISION', b)
    })
    return { message: s.reply, cms: await flush(s) }
  }
  // A single writer serializes inbound events, sends and decisions, including async I/O.
  let queue = Promise.resolve()
  const serial = (fn) => (arg) => {
    const result = queue.then(() => fn(arg))
    queue = result.catch(() => {})
    return result
  }
  const watch = everyone
    ? serial(
        require('./observer').observe({
          env,
          clock,
          one,
          run,
          active,
          tx,
          ingest,
          save,
          record,
          schedule,
          products,
          polling,
        }),
      )
    : null
  const inbox =
    sync && env.AGENT_ID && (native || everyone || env.GROWTH_START)
      ? require('./monitor').monitor(call, env, clock, products, watch)
      : null
  const sweep = serial(tick)
  return {
    quoteAction:(action,body)=>require('./quote-actions').dispatch({db,stock},products,action,body,clock()),
    calculateSales: body=>require('./sales-api').calculate({db,stock},products,body,clock()),
    document: ({id}) => {
      const row=one('SELECT details FROM quotes WHERE id=?',id)
      const document=row && JSON.parse(row.details).document
      if(!document) throw Error('quote')
      return {document}
    },
    refresh: () => inbox?.refresh(),
    event: serial(ingest),
    stats,
    decision: serial(decision),
    callback: serial(callback),
    tick: async () => {
      if (busy) return { busy: true }
      busy = true
      try {
        // Refresh before entering the serialized sweep. The observer uses the same queue.
        if (inbox) await inbox.refresh()
        return await sweep()
      } finally {
        busy = false
      }
    },
    db,
    stock,
    active,
  }
}
module.exports = { build }
