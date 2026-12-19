const jobs=new Map()
function claim(type,id){
 const job=jobs.get(id)
 if(!job||job.type!==type)throw Error('invalid claim')
 jobs.delete(id)
 return job
}
async function call(path,method='GET',payload={}){
 const type=path==='ai'?'ai':'kipps'
 if(type==='kipps'&&!/^\/(api\/v1\/contacts|integrations)\//.test(path))throw Error('invalid route')
 const id=crypto.randomUUID()
 jobs.set(id,{type,path,method,payload})
 try{
 const r=await fetch('http://n8n:5678/webhook/matrix-'+type,{method:'POST',headers:{'X-Matrix':process.env.BRIDGE_KEY,'content-type':'application/json'},body:JSON.stringify({id}),signal:AbortSignal.timeout(15000)})
 if(!r.ok)throw Error('transport '+r.status)
 const {statusCode,body}=await r.json()
 if(!(statusCode>=200&&statusCode<300))throw Object.assign(Error(type+' '+statusCode),{body})
 return body
 }finally{jobs.delete(id)}
}
module.exports={claim,call}
