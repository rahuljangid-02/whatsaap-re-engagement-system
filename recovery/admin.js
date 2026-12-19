const env=require('node:util').parseEnv(require('node:fs').readFileSync('.env','utf8'))
const [path='stats',input='{}']=process.argv.slice(2)
const body=input.startsWith('{')?input:JSON.stringify({action:input})
fetch((path==='matrix-decision'?'http://127.0.0.1:5678/webhook/':'http://127.0.0.1:5680/')+path,{method:'POST',headers:{'X-Operator':env.OPERATOR_KEY,'content-type':'application/json'},body}).then(async r=>{
 const result=await r.json()
 if(path==='inspect')console.log(r.status,{agents:Array.isArray(result.agents)?result.agents.map(a=>[a.id,a.templates?.length,a.error]):result.agents,fields:result.fields?.length||result.fields,conversations:result.conversations,tags:result.tags})
 else console.log(r.status,result)
})
