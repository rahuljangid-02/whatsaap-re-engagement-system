const fs=require('node:fs'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process')
const uuid=()=>crypto.randomUUID(), key=()=>crypto.randomBytes(32).toString('hex')
fs.mkdirSync('.recovery',{recursive:true})
// Workflow 11 saves generated quotations here.
fs.mkdirSync('data/matrix-quotes',{recursive:true})
if(!fs.existsSync('.env'))fs.writeFileSync('.env',fs.readFileSync('.env.example','utf8').replace('BRIDGE_KEY=', 'BRIDGE_KEY='+key()).replace('OPERATOR_KEY=', 'OPERATOR_KEY='+key()))
const env=require('node:util').parseEnv(fs.readFileSync('.env','utf8'))
if(!env.BRIDGE_KEY||!env.OPERATOR_KEY)throw Error('Configure keys in .env')
const header=(id,name)=>({httpHeaderAuth:{id,name}})
const auth=header(env.INBOUND_CREDENTIAL_ID||'SET_INBOUND_ID','Matrix incoming')
const byName=name=>name==='Get CMS Contacts'?header(env.KIPPS_CREDENTIAL_ID||'SET_KIPPS_ID','Kipps API'):{googlePalmApi:{id:env.GEMINI_CREDENTIAL_ID||'SET_GEMINI_ID',name:'Gemini'}}
if(process.argv.includes('--deploy')&&(!env.INBOUND_CREDENTIAL_ID||!env.KIPPS_CREDENTIAL_ID))throw Error('Set n8n credential IDs in .env before deploying')
const credential=(id,name,header,value)=>({id,name,type:'httpHeaderAuth',data:{name:header,value}})
const creds=[credential('MatrixPrivate001','Matrix internal','X-Matrix',env.BRIDGE_KEY),credential('MatrixManager001','Matrix operator','X-Operator',env.OPERATOR_KEY)]
const ref=i=>({httpHeaderAuth:{id:creds[i].id,name:creds[i].name}})
const internal=ref(0), operator=ref(1)
const settings={executionOrder:'v1',saveDataSuccessExecution:'none',saveDataErrorExecution:'none',saveManualExecutions:false,saveExecutionProgress:false,timezone:'Asia/Kolkata'}
function webhook(path,credentials){return {name:'Authenticated '+path,type:'webhook',typeVersion:2.1,webhookId:uuid(),credentials,parameters:{httpMethod:'POST',path,authentication:'headerAuth',responseMode:'lastNode',options:{}}}}
function http(name,url,body,credentials=internal,method='POST'){
 const parameters={method,url,authentication:'genericCredentialType',genericAuthType:'httpHeaderAuth',options:{timeout:45000,redirect:{redirect:{followRedirects:false}}}}
 if(body)Object.assign(parameters,{sendBody:true,specifyBody:'json',jsonBody:body})
 return {name,type:'httpRequest',typeVersion:4.2,credentials,parameters}
}
function flow(id,name,...nodes){
 let connections={}
 nodes.forEach((n,i)=>{n.position=[i*280,0];n.type='n8n-nodes-base.'+n.type;n.id=uuid()
 if(i)connections[nodes[i-1].name]={main:[[{node:n.name,type:'main',index:0}]]}})
 return {id,name,nodes,connections,settings,active:false,versionId:uuid()}
}
const post=(name,path,body='={{ $json.body }}')=>http(name,'http://recovery:5680/'+path,body)
const request=http('Kipps API','={{ "https://backend.kipps.ai" + $json.path }}','={{ $json.payload }}',byName('Get CMS Contacts'),'={{ $json.method }}')
request.parameters.options.response={response:{fullResponse:true,neverError:true,responseFormat:'json'}}
const gem=http('Gemini','https://generativelanguage.googleapis.com/v1beta/models/'+(env.GEMINI_MODEL||'gemini-3.5-flash')+':generateContent','={{ $json.payload }}',byName('Google Gemini Chat Model'))
Object.assign(gem.parameters,{authentication:'predefinedCredentialType',nodeCredentialType:'googlePalmApi'})
gem.parameters.options=request.parameters.options
const claim=type=>post('Redeem one-time request','claim/'+type)
const workflows=[
flow('MatrixInbound001','Matrix A | Retailer conversation',webhook('matrix-inbound',auth),post('Identify, quote and sync','event')),
flow('MatrixRecover001','Matrix B | Recover inactive enquiries',{name:'Every 15 seconds',type:'scheduleTrigger',typeVersion:1.2,parameters:{rule:{interval:[{field:'seconds',secondsInterval:15}]}}},post('Recheck, recover and reconcile','tick','{}')),
flow('MatrixApprove001','Matrix C | Approval and attribution',webhook('matrix-decision',operator),post('Resolve approval or read conversions','decision')),
flow('MatrixGateway001','Matrix | Kipps transport',webhook('matrix-kipps',internal),claim('kipps'),request),
flow('MatrixGemini0001','Matrix | Gemini classification',webhook('matrix-ai',internal),claim('ai'),gem)]
workflows.forEach((w,i)=>fs.writeFileSync('workflows/'+(12+i)+'_matrix_'+['inbound','recovery','approval','kipps','ai'][i]+'.json',JSON.stringify(w,null,2)))
if(process.argv.includes('--deploy')){
 const run=(...args)=>execFileSync('docker',['compose','exec','-T','n8n',...args],{stdio:'inherit'})
 // On first start n8n builds its database. Importing before it is ready fails with a locked database.
 const probe='fetch("http://127.0.0.1:5678/healthz/readiness").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))'
 for(let i=0;;i++){
 try{execFileSync('docker',['compose','exec','-T','n8n','node','-e',probe],{stdio:'ignore'});break}catch{
 if(i===60)throw Error('n8n is not ready. Check: docker compose logs n8n')
 if(!i)console.log('Waiting for n8n to finish starting...')
 Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2000)
 }}
 function load(kind,items){
 const path='/tmp/matrix-'+uuid()+'.json'
 execFileSync('docker',['compose','exec','-T','n8n','sh','-c','umask 077; cat > '+path],{input:JSON.stringify(items)})
 try{run('n8n','import:'+kind,'--input='+path)}finally{run('node','-e','require("fs").unlinkSync('+JSON.stringify(path)+')')}
 }
 const selected=env.GEMINI_CREDENTIAL_ID?workflows:workflows.slice(0,4)
 // The exported quotation workflow has no ID or credential, so bind both on deploy.
 if(env.STAGED_SALES!=='true' && !env.SALES_HEADER_HASH){
  const sales=JSON.parse(fs.readFileSync('workflows/11_matrix_sales.json','utf8'))
  sales.nodes.find(n=>n.type==='n8n-nodes-base.webhook').credentials=auth
  selected.push({...sales,id:'MatrixSales00001',active:false,versionId:uuid()})
 }
 if(selected.length>1)load('credentials',creds)
 load('workflow',selected)
 for(const w of selected)run('n8n','publish:workflow','--id='+w.id)
}

