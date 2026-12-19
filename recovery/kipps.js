const root='/api/v1/contacts/',contacts=root+'contacts/',wa='/integrations/external/whatsapp/'
function normalize(value){
 if(typeof value!=='string'||!/^[+()\d\s.-]+$/.test(value))throw Error('phone')
 let digits=value.replace(/\D/g,'').replace(/^00/,'')
 if(digits.length===10&&!value.startsWith('+'))digits='91'+digits
 if(!/^[1-9]\d{7,14}$/.test(digits))throw Error('phone')
 return '+'+digits
}
const date=t=>t?new Date(t).toISOString():''
// Kipps also returns UTC times without an offset. Keep Windows and Docker consistent.
const timestamp=v=>Date.parse(typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(v)?v+'Z':v)
function retailerProfile(contact){
 const clean=value=>{
 const v=typeof value==='string'?value.trim().replace(/\s+/g,' '):''
 return !v||/^(retailer|customer|unknown|n\/?a|null|undefined|none|skip|pickup|[-.]+|[+()\d\s.-]+)$/i.test(v)?'':v
 }
 const f=contact?.custom_fields||{}
 const business=clean(f.business_name)
 const personal=[contact?.first_name,contact?.last_name].map(clean).filter(Boolean).join(' ')
 return {name:business||personal,city:clean(f.city)}
}
function fields(s){
 return {business_name:s.name,city:s.city,product_required:s.product||'',required_quantity:s.qty,quoted_amount:(s.quote?.total||0)/100,
 sales_stage:s.stage,conversation_summary:[s.stage,s.product,s.qty,s.reason,s.reply].filter(Boolean).join(' · ').slice(0,480),
 customer_priority:s.priority,enquiry_id:s.id,quotation_id:s.quote?.id||'',last_activity_at:date(s.activity),last_customer_message_at:date(s.inbound),
 last_followup_at:date(s.lastFollow),next_followup_at:date(s.due),followup_count:s.count,last_message:s.message,objection:['PRICE_HIGH','DISCOUNT'].includes(s.reason)?s.reason:'',
 customer_intent:s.intent,whatsapp_consent:s.consent,reengagement_status:s.status,negotiation_attempts:s.tries,requested_discount:s.requested||0,offered_discount:s.offered||0,
 human_approval_required:!!s.approval,order_id:s.order||'',recovered_revenue:(s.revenue||0)/100,conversion_source:s.source||''}
}
function connect(call,env){
 async function history(phone){
 const query=phone.startsWith('+91')?phone.slice(3):phone.slice(1)
 const r=await call('/integrations/whatsapp-conversation-by-number/?page_size=100&search='+encodeURIComponent(query))
 const exact=r.results.filter(c=>normalize(c.phone_number)===phone)
 const rows=exact.filter(c=>c.whatsapp_agent_uuid===env.AGENT_ID)
 if(r.next||rows.length>1)throw Error('ambiguous')
 if(!rows.length)throw Error(exact.length?'different agent':'no conversation')
 const c=rows[0],messages=c.messages.filter(x=>x.role==='user').sort((a,b)=>timestamp(a.created_at)-timestamp(b.created_at))
 const replies=c.messages.filter(m=>m.role==='assistant').sort((a,b)=>timestamp(a.created_at)-timestamp(b.created_at))
 if(!messages.length)throw Error(c.manual_reply_enabled!==false?'manual':'awaiting first message')
 return messages.map(m=>{
 const at=timestamp(m.created_at)
 if(!Number.isFinite(at))throw Error('missing message')
 const after=replies.filter(r=>timestamp(r.created_at)>at)
 const text=typeof m.content==='string'?m.content.trim():''
 return {manual:c.manual_reply_enabled!==false,id:String(m.id||m.message_id||''),text,at,name:c.profile_name,
 outbound:after.length,lastReply:timestamp(after.at(-1)?.created_at),delivery:after.at(-1)?.delivery_status||null,failed:!!after.at(-1)?.error_message}
 })
 }
 const latest=async phone=>{
 const last=(await history(phone)).at(-1)
 if(!last.id||!last.text)throw Error('missing message')
 return last
 }
 async function lookup(phone){
 const q=phone.startsWith('+91')?phone.slice(3):phone.slice(1)
 const r=await call(contacts+'?search='+encodeURIComponent(q)+'&page_size=100')
 const rows=r.results.filter(c=>normalize(c.phone_number)===phone)
 if(r.next||rows.length>1)throw Error('ambiguous')
 if(!rows.length)return null
 const contact=await call(contacts+rows[0].id+'/')
 if(normalize(contact.phone_number)!==phone)throw Error('identity')
 return contact
 }
 async function sync(s){
 if(!['name','id'].includes(env.FIELD_KEY)||s.phone!==normalize(env.TEST_PHONE))throw Error('mapping')
 let c=await lookup(s.phone)
 if(!c){
 try{await call(contacts,'POST',{phone_number:s.phone,first_name:s.name||'Retailer',source:'WHATSAPP'})}catch(e){if(!/ 40[09]/.test(e.message))throw e}
 c=await lookup(s.phone)
 }
 if(!c)throw Error('create')
 if(c.custom_fields?.reengagement_status==='OPT_OUT'&&s.status!=='OPT_OUT'||s.consent&&String(c.custom_fields?.whatsapp_consent)==='false')throw Error('consent revoked')
 if(c.custom_fields?.enquiry_id===s.id&&['LOST','ORDER_CONFIRMED'].includes(c.custom_fields.sales_stage)&&s.stage!==c.custom_fields.sales_stage)throw Error('closed in CMS')
 const defs=await call(root+'custom-fields/'),missing=[],updates={},names={}
 for(const [name,value] of Object.entries(fields(s))){
 const def=defs.find(f=>f.name===name)
 if(!def||def.type==='single_select'&&!def.options.includes(value)){missing.push(name);continue}
 // The native sender-scoped agent owns these fields. Never replay a stale local
 // value or copy a person's name into the business_name field.
 if(['business_name','city'].includes(name))continue
 updates[def[env.FIELD_KEY]]=value;names[def[env.FIELD_KEY]]=def[env.READ_KEY||env.FIELD_KEY]
 }
 const tags=[...new Set([...(c.tags||[]).map(t=>typeof t==='string'?t:t.name),'Matrix Retailer'])]
 const custom_fields={}
 for(const [k,v] of Object.entries(c.custom_fields||{})){
 const def=defs.find(f=>f.id===k||f.name===k)
 custom_fields[def?.[env.FIELD_KEY]||k]=v
 }
 const url=contacts+c.id+'/'
 await call(url,'PATCH',{custom_fields:{...custom_fields,...updates},tags})
 const check=await call(url)
 if(normalize(check.phone_number)!==s.phone||!tags.every(t=>check.tags.some(v=>(v.name||v)===t))||
 Object.entries(updates).some(([k,v])=>String(check.custom_fields[names[k]]??'')!==String(v)))throw Error('readback')
 return {missing}
 }
 async function check(s){
 const c=await lookup(s.phone),f=c.custom_fields
 if(env.READ_KEY==='id'||env.FIELD_KEY==='id'&&!env.READ_KEY){
 for(const d of await call(root+'custom-fields/'))f[d.name]=f[d.id]
 }
 if(![true,'true'].includes(f.whatsapp_consent)||f.enquiry_id!==s.id||f.sales_stage!==s.stage||f.reengagement_status!==s.status)return false
 const last=await latest(s.phone)
 return !last.manual&&last.at===s.inbound&&last.text===s.message
 }
 async function send(s,d){
 if(!env.AGENT_ID||s.phone!==normalize(env.TEST_PHONE))throw Error('target')
 const config=JSON.parse(env.TEMPLATES||'{}')[d.strategy+'_'+s.lang+'_'+(s.count+1)]
 if(!config?.name||config.approved!==true)throw Error('template')
 const values={name:s.name||s.greeting,product:s.product,quantity:s.qty,amount:s.quote?.total/100,message:d.message}
 const parameters={}
 for(const [key,value] of Object.entries(config.variables)){
 if(!values[value])throw Error('variable')
 parameters[key]=String(values[value])
 }
 const r=await call(wa+'send-template/','POST',{agent_uuid:env.AGENT_ID,to:s.phone,template_name:config.name,parameters})
 if(!r.message_id||r.error||r.success===false)throw Error('unknown receipt')
 return {message_id:r.message_id,status:r.status||'accepted'}
 }
 function configured(s,d){
 const cfg=JSON.parse(env.TEMPLATES||'{}')[d.strategy+'_'+s.lang+'_'+(s.count+1)]
 return !!(cfg?.approved===true&&cfg.name&&cfg.variables&&Object.keys(cfg.variables).length)
 }
 return {sync,latest,history,lookup,check,send,configured}
}
module.exports={connect,fields,normalize,retailerProfile,timestamp}
