const fs=require('node:fs'),{DatabaseSync}=require('node:sqlite')
const {parse,respond,price,quote,draft}=require('./dialog')
const {normalize,connect,retailerProfile}=require('./kipps')
const uuid=()=>crypto.randomUUID(),iso=t=>t?new Date(t).toISOString():null
const terminal=s=>['ORDER_CONFIRMED','LOST'].includes(s.stage)
function csv(path){
 const [header,...rows]=fs.readFileSync(path,'utf8').trim().split(/\r?\n/).map(l=>l.split(',').map(x=>x.trim().replace(/^"|"$/g,'')))
 return rows.map(row=>Object.fromEntries(header.map((k,i)=>[k,row[i]])))
}
function build(path,dir,env,call,clock=Date.now){
 const db=new DatabaseSync(path)
 db.exec(fs.readFileSync(__dirname+'/schema.sql','utf8'))
 const run=(sql,...a)=>db.prepare(sql).run(...a),all=(sql,...a)=>db.prepare(sql).all(...a),one=(sql,...a)=>db.prepare(sql).get(...a)
 const products=csv(dir+'/products.csv')
 for(const p of csv(dir+'/inventory.csv'))run('INSERT OR IGNORE INTO inventory VALUES (?,?)',p.product_id,Number(p.available_stock))
 const stock=p=>one('SELECT stock FROM inventory WHERE product=?',p)?.stock??0
 const active=phone=>JSON.parse(one('SELECT state FROM journeys WHERE active=1 AND phone=?',phone)?.state||'null')
 const save=s=>run('INSERT INTO journeys VALUES(?,?,1,?,1) ON CONFLICT(id) DO UPDATE SET state=excluded.state,dirty=1',s.id,s.phone,JSON.stringify(s))
 const record=(id,s,kind,data)=>run('INSERT INTO events VALUES(?,?,?,?,?)',id,s.id,clock(),kind,JSON.stringify(data))
 const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{let result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}}
 const ai=require('./ai').classifier(call,clock),cms=connect(call,env)
 const native=env.REMINDER_OWNER==='kipps'
 const inbox=native&&env.SYNC_CMS==='true'&&env.AGENT_ID?require('./monitor').monitor(call,env,clock,products):null
 const live=!native&&env.LIVE_SEND==='true',sync=env.SYNC_CMS==='true'
 const delays={INCOMPLETE:30,PRICE:30,QUOTE:120,PRICE_HIGH:120,DISCOUNT:120,PENDING:240,SECOND:720,DELIVERY:120,STOCK:30,REPEAT:43200,...(env.MODE==='demo'?{INCOMPLETE:1,PRICE:1,QUOTE:2,PRICE_HIGH:2,DISCOUNT:2,PENDING:2,SECOND:2,STOCK:1}:{}),...JSON.parse(env.DELAY_MINUTES||'{}')}
 const schedule=s=>{
 s.due=null
 if(!s.consent||terminal(s)||s.approval||s.manual||!s.reason||s.count>=2)return
 s.due=s.count?s.lastFollow+delays.SECOND*60000:s.reason==='CALLBACK'?s.pause:s.inbound+(delays[s.reason]||120)*60000
 if(s.quote&&s.due>=s.quote.expires)s.due=null
 if(s.due&&!s.count&&s.status==='NOT_REQUIRED')s.status='FOLLOWUP_SCHEDULED'
 }
 const eligible=(s,t)=>{
 const hour=new Date(t+19800000).getUTCHours()
 return !!(s.due&&t>=s.due&&s.consent&&!terminal(s)&&!s.approval&&!s.manual&&s.count<2&&hour>=+env.QUIET_END&&hour<+env.QUIET_START&&(!s.quote||s.quote.expires>t)&&(!s.pid||stock(s.pid)>=Math.max(s.qty,+products.find(p=>p.product_id===s.pid).min_order_qty)))
 }
 async function flush(s){
 if(!sync)return 'DISABLED'
 try{
 const info=await cms.sync(s)
 run('UPDATE journeys SET dirty=? WHERE id=? AND state=?',info.missing.length?1:0,s.id,JSON.stringify(s))
 return info.missing.length?'PARTIAL':'VERIFIED'
 }catch(e){return 'PENDING'}
 }
 const duplicate=id=>JSON.parse(one('SELECT data FROM events WHERE id=?',id)?.data||'null')?.reply
 async function ingest(body,verified=false){
 if(sync&&!verified&&!body.phone){
 const phone=normalize(env.TEST_PHONE),last=await cms.latest(phone)
 if(last.manual||last.text!==body.text?.trim()||Math.abs(clock()-last.at)>300000)throw Error('identity')
 return ingest({phone,event_id:last.id,timestamp:iso(last.at),text:last.text,profileName:last.name},true)
 }
 const phone=normalize(body.phone),text=body.text?.trim(),at=Date.parse(body.timestamp),now=clock()
 if(!text||text.length>1200||typeof body.event_id!=='string'||!body.event_id||body.event_id.length>180||!Number.isFinite(at)||at>now+30000)throw Error('event')
 if((sync||live)&&phone!==normalize(env.TEST_PHONE))throw Error('recipient')
 const eid=phone+'|'+body.event_id
 const prior=duplicate(eid)
 if(prior)return {...prior,duplicate:true}
 if((sync||live)&&!verified){
 const latest=await cms.latest(phone)
 if(latest.manual||latest.text!==text||latest.at!==at||latest.id!==body.event_id)throw Error('unverified')
 body.profileName=latest.name
 }
 let s=active(phone)
 if(s&&at<=s.inbound)return {ignored:true}
 if(sync&&now-at>300000&&!['STOP','DECLINE'].includes(parse(text,products).intent))return {ignored:true}
 const x=parse(text,products)
 let profile
 if(sync){
 try{profile=await cms.lookup(phone)}
 catch(error){
 // Keep the retryable local journey during an outage. Never guess between contacts.
 if(['identity','ambiguous'].includes(error.message)||(!s&&!['STOP','DECLINE'].includes(x.intent)))throw error
 }
 if(profile?.custom_fields?.reengagement_status==='OPT_OUT')return {status:'OPT_OUT'}
 }
 if(x.intent==='UNKNOWN'&&env.USE_AI==='true'){
 const a=await ai({text,product:s?.product,stage:s?.stage,quantity:s?.qty,quote:s?.quote?.total,objection:s?.reason,attempts:s?.tries,prior:s?.message,priority:s?.priority,followups:s?.count})
 if(a)x.intent=a.intent
 }
 if(s?.status==='OPT_OUT')return {status:'OPT_OUT'}
 if(s&&terminal(s)&&!x.product&&x.intent!=='STOP')return {stage:s.stage,order_id:s.order,message:s.reply}
 if(x.intent==='LATER'){
 const duration=text.match(/(\d+)\s*(minutes?|mins?|hours?|घंटे|मिनट)/i)
 if(duration)x.callback=at+Number(duration[1])*60000*(/hour|घंटे/i.test(duration[2])?60:1)
 else if(/tomorrow|कल/i.test(text))x.callback=at+86400000
 }
 const old=s
 const fresh=!s||terminal(s)||x.product&&s.pid&&s.pid!==x.product.product_id
 if(fresh)s={id:uuid(),phone,stage:'NEW_LEAD',lang:old?.lang??0,consent:old?.consent||false,qty:0,tries:0,count:0,name:old?.name||'',city:old?.city||'',status:'NOT_REQUIRED'}
 const p=x.product||products.find(p=>p.product_id===s.pid)
 const result=tx(()=>{
 if(fresh&&old){run('UPDATE journeys SET active=0 WHERE id=?',old.id);if(old.approval)run("UPDATE approvals SET status='SUPERSEDED' WHERE id=?",old.approval)}
 if(s.count){run("UPDATE attempts SET responded=1 WHERE journey=? AND status='ACCEPTED' AND at<?",s.id,at);s.status='CUSTOMER_RESPONDED'}
 if(!s.approval&&x.qty&&['ENQUIRY','PRICE'].includes(x.intent)&&x.qty!==s.qty){s.qty=x.qty;s.quote=null;s.offer=null;s.tries=0;s.offered=0}
 if(p)Object.assign(s,{pid:p.product_id,product:p.product_name,unit:p.unit})
 if(typeof body.consent==='boolean'&&(!live&&!sync||body.consent===false))s.consent=body.consent
 if((sync||live)&&env.TEST_CONSENT==='true'&&old?.consent!==false&&body.consent!==false)s.consent=true
 for(const k of ['name','city'])if(typeof body[k]==='string'&&!sync)s[k]=body[k].slice(0,80)
 if(sync&&profile!==undefined)Object.assign(s,retailerProfile(profile))
 if(sync)s.greeting=String(body.profileName||profile?.first_name||s.greeting||'').slice(0,60)
 Object.assign(s,{lang:x.lang??s.lang,episode:eid,inbound:at,activity:now,intent:x.intent,message:text,count:0,due:null,strategy:null,manual:body.manual===true,priority:s.qty>=100?'High':'Medium'})
 const ops={
 escalate(){
 s.approval=uuid();s.stage='APPROVAL_PENDING';s.status='ESCALATED'
 run("INSERT INTO approvals VALUES(?,?,?,'PENDING',?)",s.approval,s.id,now,JSON.stringify({product:s.product,qty:s.qty,request:s.requested,offer:s.offer}))
 return ['Sent for wholesaler review.','मालिक की मंजूरी बाकी है।','Wholesaler approval pending.'][s.lang]
 },
 order(){
 const q=s.quote
 if(q.product!==s.pid||q.qty!==s.qty||q.expires<=now||!run('UPDATE inventory SET stock=stock-? WHERE product=? AND stock>=?',s.qty,s.pid,s.qty).changes)throw Error('stock')
 s.order=uuid()
 const recovered=!!one("SELECT id FROM attempts WHERE journey=? AND status='ACCEPTED' AND responded=1 AND at>=? AND at<?",s.id,now-Number(env.ATTRIBUTION_HOURS||168)*3600000,at)
 s.revenue=recovered?q.total:0;s.source=recovered?'WHATSAPP_RECOVERY':'DIRECT'
 run('INSERT INTO orders VALUES(?,?,?,?,?,?)',s.order,s.id,q.id,q.total,+recovered,now)
 s.stage='ORDER_CONFIRMED';s.status=recovered?'RECOVERED':'STOPPED'
 return ['Order confirmed','ऑर्डर पक्का','Order pakka'][s.lang]+' '+s.order+' · INR '+q.total/100
 }}
 const previous=s.quote?.id
 s.reply=respond(s,x,p,stock(s.pid||''),now,ops)
 if(s.quote&&s.quote.id!==previous)run('INSERT INTO quotes VALUES(?,?,?)',s.quote.id,s.id,JSON.stringify(s.quote))
 if(s.stage==='NEGOTIATING')s.status='NEGOTIATING'
 else if(s.status==='NEGOTIATING')s.status='NOT_REQUIRED'
 if(['STOP','DECLINE'].includes(x.intent)&&s.approval){run("UPDATE approvals SET status='CANCELLED' WHERE id=?",s.approval);s.approval=null}
 schedule(s);save(s)
 const reply={message:s.reply,enquiry_id:s.id,quotation_id:s.quote?.id,amount:s.quote?.total/100||undefined,order_id:s.order,stage:s.stage,status:s.status,strategy:s.strategy,next:iso(s.due)}
 record(eid,s,'INBOUND',{text,reply,discount:x.discount,offer:s.offer,at})
 return reply
 })
 result.cms=await flush(s)
 return result
 }
 let lastSync=0,busy=false
 const polling={checked:null,state:sync?'waiting':'off'}
 async function tick(){
 if(inbox)void inbox.refresh()
 const now=clock(),out=[]
 if(sync&&env.TEST_PHONE&&env.AGENT_ID&&(active(normalize(env.TEST_PHONE))||env.POLL_AFTER)){
 try{
 const phone=normalize(env.TEST_PHONE),messages=await cms.history(phone),s=active(phone)
 polling.state=messages.at(-1).manual?'manual':'connected'
 polling.checked=iso(clock())
 const since=s?.inbound||Date.parse(env.POLL_AFTER)
 const lastSeen=messages.at(-1)
 Object.assign(polling,{lastInbound:iso(lastSeen.at),lastReply:iso(lastSeen.lastReply),outbound:lastSeen.outbound,delivery:lastSeen.delivery})
 polling.activity=lastSeen.at<=Date.parse(env.POLL_AFTER)&&!s?'Waiting for a new customer message':
 lastSeen.failed?'Agent response failed':!lastSeen.outbound?'Waiting for the agent to reply':
 lastSeen.outbound>1?'Additional outbound messages observed':'One agent reply observed'
 if(Number.isFinite(since))for(const last of messages.filter(m=>m.at>since)){
 if(!last.id||!last.text){polling.state='unreadable inbound';return {blocked:polling.state}}
 if(now-last.at>300000&&!['STOP','DECLINE'].includes(parse(last.text,products).intent)){
 polling.state='stale history'
 continue
 }
 if(last.manual&&!['STOP','DECLINE'].includes(parse(last.text,products).intent))return {blocked:'manual'}
 await ingest({phone,text:last.text,timestamp:iso(last.at),event_id:last.id,manual:last.manual,profileName:last.name},true)
 }
 }catch(e){
 polling.checked=iso(clock())
 polling.state=['manual','ambiguous','different agent','no conversation','missing message','awaiting first message'].includes(e.message)?e.message:'conversation unavailable'
 return {blocked:polling.state}
 }
 }
 if(sync&&now-lastSync>=60000){
 lastSync=now
 for(const row of all('SELECT state FROM journeys WHERE dirty=1 AND active=1 LIMIT 5'))await flush(JSON.parse(row.state))
 }
 for(const row of all('SELECT state FROM journeys WHERE active=1')){
 const s=JSON.parse(row.state)
 if(sync&&(polling.state!=='connected'||s.phone!==normalize(env.TEST_PHONE)))continue
 // Recover a missing timer only for a known open episode, using the original inbound time.
 if(!s.due&&s.episode&&s.inbound&&s.consent&&!s.manual&&!s.approval&&!s.order&&
    ['NEW_LEAD','QUALIFIED','QUOTATION_SENT','NEGOTIATING','FOLLOW_UP_PENDING'].includes(s.stage)&&
    ['FOLLOWUP_SCHEDULED','INACTIVE','NEGOTIATING','CUSTOMER_RESPONDED','FOLLOWUP_1_SENT'].includes(s.status)&&
    s.reason&&s.reason!=='CALLBACK'&&s.count<2&&(!s.count||s.lastFollow)&&
    (!s.quote||s.quote.expires>now)){
   schedule(s)
   if(s.due)save(s)
 }
 if(s.stage==='ORDER_CONFIRMED'&&s.consent&&env.REORDER_OPT_IN==='true'&&now>=s.activity+delays.REPEAT*60000){
 tx(()=>{
 run('UPDATE journeys SET active=0 WHERE id=?',s.id)
 const repeat={id:uuid(),phone:s.phone,name:s.name,city:s.city,lang:s.lang,consent:true,stage:'QUALIFIED',status:'FOLLOWUP_SCHEDULED',qty:0,pid:s.pid,product:s.product,unit:s.unit,tries:0,count:0,reason:'REPEAT',episode:uuid(),inbound:s.inbound,activity:now,due:now,message:s.message,intent:'REORDER_CHECK',priority:s.priority}
 save(repeat);record(uuid(),repeat,'REORDER_CHECK',{priorOrder:s.order})
 })
 continue
 }
 if(!s.due||now<s.due)continue
 if(s.quote&&now>=s.quote.expires){s.status='STOPPED';s.due=null;save(s);continue}
 if(!s.abandoned){s.abandoned=now;s.drop=s.reason;s.status='INACTIVE';save(s)}
 if(!eligible(s,now))continue
 const id=s.episode+'#'+(s.count+1),d=draft(s)
 if(one('SELECT id FROM attempts WHERE id=?',id))continue
 if(live){
 if(!sync||env.KIPPS_QUIET_DISABLED!=='true'||env.TEST_CONSENT!=='true'||!cms.configured(s,d)||await flush(s)!=='VERIFIED')continue
 try{if(!await cms.check(s))continue}catch{continue}
 if(!eligible(active(s.phone),clock()))continue
 }
 run('INSERT INTO attempts VALUES(?,?,?,?,?,?,?,?,?,0)',id,s.id,s.phone,clock(),s.count+1,s.reason,d.strategy,live?'SENDING':'PREVIEW',d.message)
 if(!live){out.push(d);continue}
 let receipt
 try{receipt=await cms.send(s,d)}catch{
 run("UPDATE attempts SET status='REVIEW' WHERE id=?",id);continue
 }
 tx(()=>{
 run("UPDATE attempts SET status='ACCEPTED',detail=? WHERE id=?",JSON.stringify(receipt),id)
 s.count++;s.lastFollow=s.activity=clock();s.status='FOLLOWUP_'+s.count+'_SENT';s.stage='FOLLOW_UP_PENDING'
 schedule(s);save(s);record(uuid(),s,'OUTREACH',d)
 })
 await flush(s);out.push({accepted:true})
 }
 return {processed:out.length,previews:live?[]:out}
 }
 function stats(){
 const states=all('SELECT state FROM journeys').map(r=>JSON.parse(r.state)),current=all('SELECT state FROM journeys WHERE active=1').map(r=>JSON.parse(r.state))
 const abandoned=states.filter(s=>s.abandoned).length
 const a=one("SELECT count(distinct journey) reached,count(distinct case when responded then journey end) returned,count(distinct phone) contacted,count(distinct case when responded then phone end) responded,count(case when n=1 then 1 end) first,count(case when n=2 then 1 end) second FROM attempts WHERE status='ACCEPTED'")
 a.reasons={}
 a.polling=polling
 a.inbox=inbox?.stats()
 a.reminderOwner=native?'kipps':'n8n'
 a.reminderBlocks=[]
 if(sync){
 if(polling.state!=='connected')a.reminderBlocks.push(polling.state)
 if(env.TEST_CONSENT!=='true')a.reminderBlocks.push('consent missing')
 if(!native&&env.KIPPS_QUIET_DISABLED!=='true')a.reminderBlocks.push('Kipps quiet reminder setting unverified')
 if(!native&&!Object.values(JSON.parse(env.TEMPLATES||'{}')).some(t=>t.approved===true&&t.name))a.reminderBlocks.push('no approved templates configured')
 }
 a.pendingSync=one('SELECT COUNT(*) AS n FROM journeys WHERE active=1 AND dirty=1').n
 a.previews=all("SELECT detail FROM attempts WHERE status='PREVIEW' ORDER BY at DESC LIMIT 5").map(r=>r.detail)
 for(const s of states.filter(s=>s.abandoned)){
 const reason=s.drop||s.reason||'UNKNOWN'
 a.reasons[reason]=(a.reasons[reason]||0)+1
 }
 const o=one('SELECT count(*) orders,count(case when recovered then 1 end) recovered,coalesce(sum(case when recovered then amount end),0)/100.0 revenue FROM orders')
 return {...a,...o,retailers:current.length,active:current.filter(s=>!terminal(s)).length,abandoned,eligible:current.filter(s=>eligible(s,clock())).length,negotiations:current.filter(s=>s.stage==='NEGOTIATING').length,approvals:all("SELECT * FROM approvals WHERE status='PENDING'"),recoveryRate:abandoned?100*o.recovered/abandoned:0,responseRate:a.contacted?100*a.responded/a.contacted:0,performance:all('SELECT reason,strategy,status,count(*) n,sum(responded) replies FROM attempts GROUP BY 1,2,3'),live,sync}
 }
 async function decision(b){
 if(b.action==='stats')return stats()
 if(b.action==='restock'){
 if(!products.some(p=>p.product_id===b.product)||!Number.isSafeInteger(b.quantity)||b.quantity<1||b.quantity>1000000||!/^receipt-[a-zA-Z0-9-]{6,60}$/.test(b.id))throw Error('receipt')
 return tx(()=>{
 if(!one('SELECT id FROM events WHERE id=?',b.id)){
 run('UPDATE inventory SET stock=stock+? WHERE product=?',b.quantity,b.product)
 record(b.id,{id:b.product},'RESTOCK',b)
 }
 return {stock:stock(b.product)}
 })
 }
 const a=one("SELECT * FROM approvals WHERE id=? AND status='PENDING'",b.id)
 if(!a||!['approve','reject'].includes(b.action))throw Error('approval')
 const s=JSON.parse(one('SELECT state FROM journeys WHERE id=? AND active=1',a.journey).state)
 if(s.approval!==a.id)throw Error('stale')
 tx(()=>{
 if(b.action==='approve'){
 const p=products.find(p=>p.product_id===s.pid)
 const {floor,base}=price(p,s.qty)
 if(!s.qty||s.qty>stock(s.pid)||!Number.isInteger(b.unitPaise)||b.unitPaise<floor||b.unitPaise>base)throw Error('policy')
 s.reply=quote(s,p,stock(s.pid),clock(),b.unitPaise)
 run('INSERT INTO quotes VALUES(?,?,?)',s.quote.id,s.id,JSON.stringify(s.quote))
 }else{s.stage='QUALIFIED';s.offer=null;s.reply='Special pricing declined. Please request a fresh quote.';s.quote=null}
 s.approval=null;s.status='STOPPED';s.activity=clock();s.due=null
 run('UPDATE approvals SET status=? WHERE id=?',b.action,a.id);save(s);record(uuid(),s,'DECISION',b)
 })
 return {message:s.reply,cms:await flush(s)}
 }
 // A single writer serializes inbound events, sends and decisions, including async I/O.
 let queue=Promise.resolve()
 const serial=fn=>arg=>{const result=queue.then(()=>fn(arg));queue=result.catch(()=>{});return result}
 const sweep=serial(tick)
 return {event:serial(ingest),stats,decision:serial(decision),tick:async()=>{if(busy)return {busy:true};busy=true;try{return await sweep()}finally{busy=false}},db,stock,active}
}
module.exports={build}
