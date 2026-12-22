// Optional DOM test. Requires jsdom 26. Run from the repository root.
const { JSDOM } = require('jsdom'),
  fs = require('fs'),
  assert = require('assert/strict')
const { window } = new JSDOM(fs.readFileSync('recovery/index.html', 'utf8'), {
  runScripts: 'outside-only',
  url: 'http://127.0.0.1:15680/',
})
const d = window.document,
  $ = (id) => d.getElementById(id)
let now = Date.now()
const app = require('./engine').build(
  ':memory:',
  'data',
  { COMPOSE_PROJECT_NAME: 'matrix-next', MODE: 'demo', SYNC_CMS: 'false', STAGED_SALES: 'true' },
  () => {
    throw Error('external')
  },
  () => now,
)
const phone = '+12025550132'
window.fetch = async (url, r) => {
  now += 1000
  const data =
    url === '/stats'
      ? app.stats()
      : await app.event({
          phone,
          text: JSON.parse(r.body).text,
          event_id: String(now),
          timestamp: new Date(now).toISOString(),
        })
  return { ok: true, json: () => data }
}
window.confirm = () => false
window.eval(fs.readFileSync('recovery/dash.js', 'utf8'))
async function wait() {
  await new Promise((r) => setImmediate(r))
  assert.equal($('alert').textContent, '')
}
async function test() {
  $('login').dispatchEvent(new window.Event('submit'))
  await wait()
  assert.equal($('sim').hidden, false)
  assert.equal($('materials').children.length, 10)
  $('material-P001').click()
  $('material-P009').click()
  assert.match($('choose').textContent, /2 materials/)
  $('choose').click()
  await wait()
  assert.match($('answer').textContent, /Cement/)
  const choose = async (label) => {
    const action = [...$('actions').children].find((e) => e.textContent === label)
    assert.ok(action, label)
    action.click()
    await wait()
  }
  await choose('PVC Pipe')
  assert.equal(app.active(phone).pid, 'P009')
  $('turn').value = '20 pieces'
  $('try').dispatchEvent(new window.Event('submit'))
  await wait()
  await choose('Reminders yes')
  assert.ok(app.active(phone).due)
  await choose('Written quote')
  await choose('Individual')
  await choose('Pickup')
  assert.equal(app.active(phone).missing[0], 'contact_name')
  assert.equal($('answer').childElementCount, 14)
  console.log('PASS Dashboard multi-select, switch, named permission, quote and billing controls')
}
test()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => {
    app.db.close()
    window.close()
  })
