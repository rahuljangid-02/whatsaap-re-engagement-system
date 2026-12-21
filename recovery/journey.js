const config = require('./sales-journey.json')
const sales = require('../sales/sales')
const {quote, respond, price} = require('./dialog')
const format = (n) => '₹'+(n/100).toLocaleString('en-IN',{minimumFractionDigits:2})
const date = t => new Date(t).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' IST'
function render(template, values) {
  return template.replace(/{{(\w+)}}/g,(_,key)=>{
    if(values[key]==null) throw Error('Missing template field '+key)
    return values[key]
  })
}
function copy(s,key,values={}) {
  const language = config.translations?.[s.lang] || {}
  return render(language[key] || config.questions[key] || config.templates[key],values)
}
const names = ['business_name','contact_name']
const labels = {company:'business_name',business:'business_name',name:'contact_name',city:'destination_city',address:'delivery_address',pin:'pincode',pincode:'pincode',gstin:'gstin',alternate:'alternate_number'}
function collect(s,text,details={},profile={}) {
  const d = s.details ||= {}
  const fields = profile.custom_fields || {}
  const personal = [profile.first_name,profile.last_name].filter(Boolean).join(' ')
  const input = {}
  for(const [k,v] of Object.entries(details || {}))
    if(typeof v==='string' && v.trim() && text.toLowerCase().includes(v.trim().toLowerCase())) input[k]=v.trim()
  for(const m of text.matchAll(/(?:^|[,;\n])\s*(company|business|name|city|address|pin|pincode|gstin|alternate)\s*[:=]\s*([^,;\n]+)/gi))
    input[labels[m[1].toLowerCase()]]=m[2].trim()
  if (s.missing?.length && !Object.keys(input).length && !/[:=]|^(yes|no|confirm order|edit|quote|quotation|skip|order|approve|pickup|delivery|business|individual)$/i.test(text))
    input[s.missing[0]]=text
  if (/कंपनी/.test(text)) d.billing_type='business'
  if (/व्यक्तिगत/.test(text)) d.billing_type='individual'
  if (/पिकअप/.test(text)) d.fulfilment='pickup'
  if (/डिलीवरी/.test(text)) d.fulfilment='delivery'
  if (/\b(business|company)\b/i.test(text)) d.billing_type='business'
  if (/\bindividual\b/i.test(text)) d.billing_type='individual'
  if (/\b(delivery|pickup)\b/i.test(text)) d.fulfilment=text.match(/\b(delivery|pickup)\b/i)[0].toLowerCase()
  if (/\b(gst billing|gstin)\b/i.test(text)) d.gst_requested=true
  if (/^(skip gst|no gst)$/i.test(text)) {d.gst_requested=false;delete d.gstin}
  for(const key of names) {
    const v = input[key] || d[key] || (key==='business_name'?fields.business_name:fields.contact_name || personal)
    if(v && /^[\p{L}][\p{L}\p{M} .&’'()0-9-]{1,79}$/u.test(v) && !/^(unknown|none|null|skip|na|retailer|test name)$/i.test(v)) d[key]=v
  }
  if(!d.billing_type && d.business_name) d.billing_type='business'
  if(!d.billing_type && d.contact_name && !d.business_name) d.billing_type='individual'
  if(/^[\p{L}][\p{L}\p{M} .()-]{1,59}$/u.test(input.destination_city||'')) d.destination_city=input.destination_city
  if(/^.{5,180}$/u.test(input.delivery_address||'') && /\p{L}/u.test(input.delivery_address)) d.delivery_address=input.delivery_address
  const pin = text.match(/\b[1-9]\d{5}\b/)?.[0]
  if(pin) d.pincode=pin
  if(/^\+?\d{10,15}$/.test(input.alternate_number||'')) d.alternate_number=input.alternate_number
  if(input.notes?.length<=240) d.notes=input.notes
  if(/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/i.test(input.gstin||'')) {
    d.gstin=input.gstin.toUpperCase()
    d.gst_requested=true
  }
  s.name=d.business_name || d.contact_name || s.name
  return d
}
function missing(d) {
  const gate=config.stages.find(g=>g.status==='QUOTE_DETAILS')
  const rules=gate.conditional.filter(g=>Object.entries(g.when).every(([k,v])=>d[k]===v))
  return [...gate.required,...rules.flatMap(g=>g.required)].filter(k=>!d[k])
}
function processTurn(s,x,p,stock,now,ops,body,profile) {
  const text=body.text.trim()
  const normal=()=>respond(s,x,p,stock,now,ops)
  if(['STOP','DECLINE','LATER','HUMAN'].includes(x.intent) || s.approval || s.manual) {
    s.review=null
    s.phase=undefined
    s.missing=[]
    s.question=null
    const reply=normal()
    return x.intent==='STOP'?copy(s,'opt_out'):x.intent==='DECLINE'?copy(s,'closed'):reply
  }

  if (/^(reminders? yes|yes reminders?|remind me|हाँ रिमाइंडर)$/i.test(text)) {
    if (body.consent!==false && profile?.custom_fields?.whatsapp_consent!==false) s.consent=true
    return (s.consent?'Reminders enabled. ':'Permission needs verification. ')+(s.question || '')
  }
  const d=collect(s,text,body.details,profile)
  const ask=(stage,keys)=>{
    s.phase=stage
    s.missing=keys
    s.review=null
    s.reason='INCOMPLETE'
    s.question=copy(s,keys[0]==='product' && x.intent==='GREETING'?'welcome':keys[0],{...d,unit:s.unit==='Kg'?'kg':s.unit==='Box'?'boxes':s.unit?.toLowerCase()+'s',product:s.product})
    return s.question
  }
  s.wantQuote ||= /\b(quote|quotation|written price)\b|कोटेशन/i.test(text) || x.intent==='QUOTE_REQUEST'
  if(s.phase==='ESTIMATE' && /^(yes|haan|हाँ)$/i.test(text)) s.wantQuote=true
  if(!p || !s.qty) return ask('COLLECTING_ITEM',p?['quantity']:['product','quantity'])
  const result=sales({product:s.pid,quantity:s.qty},[p],[{product_id:s.pid,available_stock:stock}],s.id)
  if(!result.success) {
    s.review=s.quote=s.offer=null
    s.phase='COLLECTING_ITEM'
    s.missing=['quantity']
    s.reason=stock<+p.min_order_qty?'STOCK':'INCOMPLETE'
    return s.question=result.message
  }
  const unit=s.reviewRate || price(p,s.qty).base
  const data={product:s.product,quantity:s.qty,unit:s.unit,rate:format(unit),subtotal:format(unit*s.qty)}
  if(!s.wantQuote) {
    s.phase='ESTIMATE'
    s.reason='PRICE'
    s.missing=[]
    s.question=copy(s,'estimate',data)
    return s.question
  }
  const keys=missing({...d,whatsapp_number:s.phone})
  if(keys.length) {
    s.quote=s.offer=null
    return ask('QUOTE_DETAILS',keys)
  }
  s.missing=[]
  const billing_name=d.billing_type==='business'?d.business_name:d.contact_name
  const fulfilment_summary=d.fulfilment==='pickup'?'Pickup':[d.delivery_address,d.destination_city,d.pincode].join(', ')
  const summary=copy(s,'summary',{...data,billing_name,masked_number:'••••'+s.phone.slice(-4),fulfilment_summary})+
    (d.gst_requested?'\nGSTIN: ••••'+d.gstin.slice(-4):'')
  const version=JSON.stringify([s.pid,s.qty,d,unit,price(p,s.qty).base])
  if(s.quote && (s.quote.version!==version || now>=s.quote.expires || /^edit$/i.test(text))) {
    s.quote=s.review=s.offer=null
    s.stage='QUALIFIED'
  }
  if(s.quote) {
    if(x.intent==='CONFIRM' && !s.offer) {
      ops.order()
      s.phase='ORDER_CONFIRMED'
      return copy(s,'confirmed',{...data,billing_name,order_id:s.order})
    }
    if(s.offer && x.intent==='ACCEPT') {
      s.reviewRate=s.offer
      s.offer=s.quote=s.review=null
      return processTurn(s,{intent:'REVIEW'},p,stock,now,ops,{text:'review'},profile)
    }
    if(['DISCOUNT','LOWER','PRICE_HIGH','HUMAN'].includes(x.intent)) {
      const msg=normal()
      s.phase=s.stage
      return msg
    }
    if(/^order$/i.test(text)) {
      s.phase='ORDER_PENDING'
      s.reason='PENDING'
      return s.question=copy(s,'order_request',{quote_id:s.quote.id})
    }
    return s.quote.document
  }
  s.stage='QUALIFIED'
  s.reason='INCOMPLETE'
  if(s.review===version && /^(1|create quote|approve|बनाएं)$/i.test(text)) {
    quote(s,p,stock,now,unit)
    const q=s.quote
    q.version=version
    q.document=copy(s,'quotation',{summary,quote_id:q.id,issued_ist:date(now),expiry_ist:date(q.expires)})
    s.phase='QUOTE_SAVED'
    s.stage='QUALIFIED'
    s.review=null
    s.question=copy(s,'order_request',{quote_id:q.id})
    return q.document
  }
  if(/^(2|edit)$/i.test(text)) {
    s.review=null
    s.phase='QUOTE_DETAILS'
    return s.question=copy(s,'edit')
  }
  s.review=version
  s.phase='REVIEW_PENDING'
  s.question=copy(s,'review_question')
  return copy(s,'review',{summary})
}
module.exports={processTurn,copy,collect,missing}
