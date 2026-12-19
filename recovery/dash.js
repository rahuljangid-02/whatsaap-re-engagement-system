const $=id=>document.getElementById(id)
const el=(tag,text)=>{const e=document.createElement(tag);e.textContent=text;return e}
let data,token
async function api(path,body={}){
 const res=await fetch('/'+path,{method:'POST',headers:{'X-Operator':token,'Content-Type':'application/json'},body:JSON.stringify(body)})
 if(!res.ok)throw Error(res.status===403?'Check the local operator key.':'Request failed. Check the approval state and price limits.')
 return res.json()
}
function rows(){
 $('rows').replaceChildren()
 for(const r of data.performance){
 if($('filter').value&&r.status!==$('filter').value)continue
 const tr=el('tr','')
 for(const k of ['reason','strategy','status','n','replies'])tr.append(el('td',r[k]))
 $('rows').append(tr)
 }
 $('empty').textContent=$('rows').childElementCount?'':'No matching attempts yet.'
}
async function refresh(){
 try{
 data=await api('stats')
 const d=data
 $('login').hidden=true;$('board').hidden=false;$('key').value=''
 $('alert').textContent=''
 $('time').textContent='Updated '+new Date().toLocaleTimeString()
 if(d.sync){
 $('time').textContent+=' · WhatsApp '+d.polling.state+' · '+d.pendingSync+' pending CMS updates'
 if(d.reminderBlocks.length)$('alert').textContent='Local test checks · '+d.reminderBlocks.join(' · ')
 }
 $('mode').textContent=(d.reminderOwner==='kipps'?'Kipps follow-ups':d.live?'Live enabled':'Preview only')+' · CMS '+(d.sync?'enabled':'off')
 if(d.reminderOwner==='kipps')$('time').textContent+=' · Check the Kipps inbox for delivery. Send counts here cover n8n only.'
 if(d.sync&&d.polling.lastInbound){
 const india=t=>new Date(t).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' IST'
 $('time').append(el('p','Test number only · '+d.polling.activity+' · Last inbound '+india(d.polling.lastInbound)+(d.polling.lastReply?' · Last outbound '+india(d.polling.lastReply)+' ('+(d.polling.delivery||'unknown')+')':'')))
 }
 $('agentInbox').hidden=!d.inbox
 if(d.inbox){
 const india=t=>t?new Date(t).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'}):'—'
 $('scan').textContent=d.inbox.rows.length+' chats · '+d.inbox.state+' · '+india(d.inbox.checked)
 $('inboxRows').replaceChildren()
 for(const item of d.inbox.rows){
 const tr=el('tr','')
 for(const value of [item.ending,india(item.lastInbound),item.stage||'Unrecorded',item.consent?'Yes':'Not verified',item.reason,item.delivery||'—'])tr.append(el('td',value))
 $('inboxRows').append(tr)
 }
 }
 $('cards').replaceChildren()
 for(const [label,v] of Object.entries({'Attributed revenue':'₹'+d.revenue.toLocaleString('en-IN'),Retailers:d.retailers,'Active enquiries':d.active,Abandoned:d.abandoned,'Due locally':d.eligible,'First sent':d.first,'Second sent':d.second,'Retailers replied':d.responded,'Orders recovered':d.recovered,Negotiating:d.negotiations,'Awaiting approval':d.approvals.length,'Response rate':d.responseRate.toFixed(1)+'%','Recovery rate':d.recoveryRate.toFixed(1)+'%'})){
 const card=el('article',label);card.append(el('b',v));$('cards').append(card)
 }
 $('funnel').replaceChildren()
 for(const [label,n] of Object.entries({Abandoned:d.abandoned,Contacted:d.reached,Responded:d.returned,Recovered:d.recovered})){
 const row=el('div',''),bar=el('progress','');bar.max=d.abandoned||1;bar.value=n;row.className='row';row.append(el('span',label),bar,el('b',n));$('funnel').append(row)
 }
 $('reasons').textContent=Object.entries(d.reasons).map(([k,v])=>k+' · '+v).join('    /    ')||'No drop-offs recorded.'
 for(const message of d.previews)$('reasons').append(el('p','Preview · '+message))
 rows()
 $('queue').replaceChildren()
 if(!d.approvals.length)$('queue').textContent='No pending requests.'
 for(const a of d.approvals){
 const item=JSON.parse(a.details),unit=el('input',''),form=el('form','')
 unit.placeholder='Unit price in ₹';unit.type='number';unit.step='0.01';unit.min='0.01'
 $('queue').append(el('p',[a.id,item.product,item.qty,'Requested '+(item.request||0)+'%'].join(' · ')))
 form.append(unit)
 for(const action of ['approve','reject']){
 const b=el('button',action==='approve'?'Approve revised quote':'Decline exception');b.type='button'
 b.onclick=async()=>{try{
 const r=await api('decision',{id:a.id,action,unitPaise:Math.round(Number(unit.value)*100)})
 await refresh();$('alert').textContent='For manual relay · '+r.message
 }catch(e){$('alert').textContent=e.message}}
 form.append(b)
 }
 $('queue').append(form)
 }
 }catch(e){$('alert').textContent=e.message}
}
$('login').onsubmit=e=>{e.preventDefault();token=$('key').value;refresh()}
$('filter').onchange=rows;$('refresh').onclick=refresh
