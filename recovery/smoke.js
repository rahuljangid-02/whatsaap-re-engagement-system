const fs=require('node:fs'),{execFileSync}=require('node:child_process')
const env=require('node:util').parseEnv(fs.readFileSync('.env','utf8'))
if(env.LIVE_SEND!=='false'||env.SYNC_CMS!=='false')throw Error('Requires isolated preview mode')
const flow=require('../workflows/12_matrix_inbound.json')
const [hook,request]=flow.nodes
request.credentials=hook.credentials
request.parameters.url='http://127.0.0.1:5678/webhook/matrix-inbound'
request.parameters.jsonBody='={{ { phone: "+12025550185", event_id: "smoke-"+$execution.id, text: "100 bags of cement", name: "Synthetic demo", consent:true, timestamp:$now.toISO() } }}'
hook.type='n8n-nodes-base.manualTrigger';hook.typeVersion=1;hook.parameters={}
delete hook.credentials;delete hook.webhookId
flow.name='Matrix | Local synthetic smoke';flow.id='MatrixSmokeTest1'
const file='/tmp/MatrixSmokeTest1.json'
function run(args,input){return execFileSync('docker',['compose','exec','-T','-e','N8N_RUNNERS_BROKER_PORT=5698','-e','N8N_PORT=5699','n8n',...args],{input,encoding:'utf8'})}
run(['sh','-c','cat > '+file],JSON.stringify([flow]))
try{
 console.log(run(['n8n','import:workflow','--input='+file]))
 const result=run(['n8n','execute','--id='+flow.id,'--rawOutput'])
 if(!result.includes('QUOTATION_SENT')||!result.includes('35000'))throw Error('Unexpected response')
 console.log('PASS authenticated local n8n quote INR 35000')
}finally{run(['node','-e','require("fs").unlinkSync('+JSON.stringify(file)+')'])}
