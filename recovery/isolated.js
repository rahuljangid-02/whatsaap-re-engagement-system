// Run from either checkout without reading operational CSVs or replacing results.md.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'matrix-proof-'))
for (const folder of ['data', 'recovery']) fs.mkdirSync(path.join(dir, folder))
fs.writeFileSync(path.join(dir, 'data/products.csv'), [
  'product_id,product_name,category,unit,unit_price,min_order_qty',
  'P001,Cement,Cement,Bag,350,20',
  'P002,TMT Steel,Steel,Kg,65,100',
  'P003,Wall Paint,Paint,Litre,250,10',
  'P004,Red Bricks,Bricks,Piece,8,500',
  'P005,River Sand,Sand,Ton,1200,2',
  'P006,White Cement,Cement,Bag,850,5',
  'P007,Concrete Blocks,Blocks,Piece,45,100',
  'P008,Wall Putty,Paint,Bag,650,10',
  'P009,PVC Pipe,Plumbing,Piece,220,10',
  'P010,Ceramic Tiles,Flooring,Box,480,10',
].join('\n'))
fs.writeFileSync(path.join(dir, 'data/inventory.csv'), 'product_id,available_stock\nP001,400\nP002,1400\n' +
  Array.from({ length: 8 }, (_, i) => 'P' + String(i + 3).padStart(3, '0') + ',1000').join('\n'))
console.log('Temporary evidence directory', dir)
for (const script of ['../sales/test.js', 'sales-api-test.js', 'test.js', 'templates-test.js', 'pipeline.js', 'quotation-test.js', 'journey-test.js', 'context-test.js', 'staged-sync-test.js', 'demo.js']) {
  console.log(script)
  execFileSync(process.execPath, [path.join(__dirname, script)], {
    cwd: dir, stdio: 'inherit',
    env: { TEMP: dir, TMP: dir, TMPDIR: dir, TZ: process.env.TZ || 'Asia/Kolkata', MATRIX_FIXTURES: path.join(dir, 'data') },
  })
}
