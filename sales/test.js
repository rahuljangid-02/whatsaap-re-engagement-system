const assert = require('node:assert/strict');
const fs = require('node:fs');
const sales = require('./sales');
function csv(file){
  const [header,...rows]=fs.readFileSync((process.env.MATRIX_FIXTURES || __dirname+'/../data')+'/'+file+'.csv','utf8').trim().split(/\r?\n/);
  return rows.map(row=>Object.fromEntries(row.replaceAll('"','').split(',').map((v,i)=>[header.split(',')[i],v])));
}
const catalog=csv('products'), inventory=csv('inventory');
const check=(billing,quantity=100,product='Cement')=>sales({billing,quantity,product},catalog,inventory,12,new Date('2026-12-18T10:00:00Z'));
assert.equal(check().status,'ESTIMATE');
assert.equal(check('PREVIEW').total_amount,35000);
assert.equal(check(null,20,'white cement').total_amount,17000);
assert.equal(check(null,20,'unknown').status,'PRODUCT');
for (const q of [0,-1,19,99999,20.5,'abc']) assert.equal(check(null,q).status,'QUANTITY');
const quote='QUOTE|Test Retail|SKIP|Delhi|35000';
const result=check(quote);
assert.equal(result.status,'GENERATED');
assert.equal(result.gstin,null);
assert.equal(result.valid_until,'2026-12-19T10:00:00.000Z');
assert.equal(check(quote.replace('35000','34000')).status,'PRICE_CHANGED');
assert.equal(check(quote.replace('SKIP','bad')).status,'GSTIN');
assert.equal(check(quote.replace('Test Retail','')).status,'NAME');
assert.equal(check(quote.replace('Delhi','')).status,'CITY');
const gst='27ABCDE1234F1Z5';
const named=check(quote.replace('SKIP',gst));
assert.equal(named.status,'GENERATED');
assert.ok(!named.message.includes(gst));
assert.equal(sales({product:'Cement',quantity:100},catalog,[],1).status,'UNVERIFIED');
const wf=require('../workflows/11_matrix_sales.json');
for (const n of wf.nodes.filter(n=>n.parameters.jsCode)) new (async()=>{}).constructor(n.parameters.jsCode);
assert.ok(wf.nodes.find(n=>n.name==='Calculate').parameters.jsCode.startsWith(sales.toString()));
console.log('Sales validations and generated n8n code passed.');
const prompt=fs.readFileSync(__dirname+'/kipps-prompt.txt','utf8');
const menu=prompt.replaceAll('\r','').split('Use this list without numbers.\n')[1].split('\nAccept several names')[0].split(/ · |\n/);
assert.doesNotMatch(prompt,/^\d+\. |reply with one number|offer 1 create quote/im);
assert.equal(menu.length,catalog.length);
assert.ok(!prompt.includes('No line breaks'));
for(const [i,p] of catalog.entries()){
  assert.equal(menu[i],p.product_name);
  assert.ok(prompt.includes(p.product_name+' '+p.min_order_qty+' '),p.product_name);
}
assert.equal(check('PREVIEW',40,'Wall Paint').total_amount,10000);
assert.equal(check('PREVIEW',50,'Wall Putty').total_amount,32500);
console.log('Named menu, minimums and two-item regression passed.');
for (const item of catalog) {
  assert.ok(prompt.includes(item.product_name+' '+item.unit_price+'/'+item.unit.toLowerCase()));
}
const steel = check('PREVIEW',100,'TMT Steel');
assert.equal(steel.status,'ESTIMATE');
assert.equal(steel.unit_price,65);
assert.equal(steel.total_amount,6500);
assert.equal(check('PREVIEW',99,'TMT Steel').status,'QUANTITY');
assert.equal(check('PREVIEW',1401,'TMT Steel').status,'QUANTITY');
const steelQuote=check('QUOTE|Test Retail|SKIP|Pickup|6500',100,'TMT Steel');
assert.equal(steelQuote.status,'GENERATED');
assert.equal(steelQuote.total_amount,6500);
assert.match(steelQuote.message,/6,500/);
console.log('TMT estimate, quote, bounds and all fallback rates passed');
