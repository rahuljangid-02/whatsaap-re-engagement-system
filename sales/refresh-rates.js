const fs = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname,'kipps-prompt.txt');
const catalog = fs.readFileSync(path.join(__dirname,'../data/products.csv'),'utf8').trim().split(/\r?\n/).slice(1);
const rates = catalog.map(line => {
  const [,name,,unit,price] = line.split(',');
  if (!name || !unit || !(Number(price)>0)) throw Error('Invalid product data');
  return name+' '+price+'/'+unit.toLowerCase();
});
const prompt = fs.readFileSync(file,'utf8').replace(/^Demo rate card in INR: .*$/m,'Demo rate card in INR: '+rates.join(', ')+'.');
if (!prompt.includes('Demo rate card in INR: ')) throw Error('Missing rate card');
fs.writeFileSync(file,prompt);
