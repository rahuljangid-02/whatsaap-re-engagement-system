const {normalize}=require('./kipps')
const ist=at=>new Date(at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',hour12:false})
module.exports=(r,env)=>{
 const start=Date.parse(env.POLL_AFTER)
 return r.results.filter(c=>c.whatsapp_agent_uuid===env.AGENT_ID).map(c=>{
 const messages=c.messages.map(m=>({...m,at:Date.parse(m.created_at)})).sort((a,b)=>a.at-b.at)
 const after=messages.filter(m=>m.at>=start)
 if(!after.length)return null
 const end=after.at(-1)
 const key=normalize(c.phone_number).slice(-4)
 return {ending:key,manual:c.manual_reply_enabled,latest:ist(end.at),total:c.total_messages,visible:messages.length,
 trace:after.map(m=>[ist(m.at),m.role,m.reply_type,m.delivery_status,m.error_message?'error':'',/follow.?up/i.test(String(m.reply_type))?'follow-up':'',m.role==='assistant'&&/\?|？/.test(m.content||'')?'asked question':'',/assign|human|handover/i.test(m.content||'')?'handoff mentioned':''].filter(Boolean).join(' '))}
 }).filter(Boolean)
}
