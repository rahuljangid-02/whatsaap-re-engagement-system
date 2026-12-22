const $ = (id) => document.getElementById(id)
const el = (tag, text) => {
  const e = document.createElement(tag)
  e.textContent = text
  return e
}
let data, token
async function api(path, body = {}) {
  const res = await fetch('/' + path, {
    method: 'POST',
    headers: { 'X-Operator': token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok)
    throw Error(
      res.status === 403
        ? 'Check the local operator key.'
        : 'Request failed. Check the approval state and price limits.',
    )
  return res.json()
}
function rows() {
  $('rows').replaceChildren()
  for (const r of data.performance) {
    if ($('filter').value && r.status !== $('filter').value) continue
    const tr = el('tr', '')
    for (const k of ['reason', 'strategy', 'status', 'n', 'replies']) tr.append(el('td', r[k]))
    $('rows').append(tr)
  }
  $('empty').textContent = $('rows').childElementCount ? '' : 'No matching attempts yet.'
}
async function refresh() {
  try {
    data = await api('stats')
    const d = data
    $('sim').hidden = !d.simulator
    if (d.simulator) materialPicker(d.catalog)
    const selected=$('documents').value
    $('documents').replaceChildren(...(d.documents||[]).map(q=>new Option(q.id,q.id)))
    if(d.documents?.some(q=>q.id===selected)) $('documents').value=selected
    $('printQuote').disabled=!d.documents?.length
    $('login').hidden = true
    $('board').hidden = false
    $('key').value = ''
    $('alert').textContent = ''
    $('time').textContent = 'Updated ' + new Date().toLocaleTimeString()
    if (d.sync) {
      $('time').textContent += ' · WhatsApp ' + d.polling.state + ' · ' + d.pendingSync + ' pending CMS updates'
      if (d.reminderBlocks.length) $('alert').textContent = 'Checks · ' + d.reminderBlocks.join(' · ')
    }
    $('mode').textContent =
      (d.reminderOwner === 'kipps' ? 'Kipps follow-ups' : d.live ? 'Live enabled' : 'Preview only') +
      ' · CMS ' +
      (d.sync ? 'enabled' : 'off')
    if (d.reminderOwner === 'kipps')
      $('time').textContent += ' · Kipps controls the live timers. Local schedules are estimates.'
    if (d.sync && d.polling.lastInbound) {
      const india = (t) =>
        new Date(t).toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          dateStyle: 'medium',
          timeStyle: 'short',
        }) + ' IST'
      $('time').append(
        el(
          'p',
          'Test number only · ' +
            d.polling.activity +
            ' · Last inbound ' +
            india(d.polling.lastInbound) +
            (d.polling.lastReply
              ? ' · Last outbound ' +
                india(d.polling.lastReply) +
                ' (' +
                (d.polling.delivery || 'unknown') +
                ')'
              : ''),
        ),
      )
    }
    $('agentInbox').hidden = !d.inbox
    if (d.inbox) {
      const india = (t) =>
        t
          ? new Date(t).toLocaleString('en-IN', {
              timeZone: 'Asia/Kolkata',
              dateStyle: 'medium',
              timeStyle: 'short',
            })
          : '—'
      const count = (reason) => d.inbox.rows.filter((r) => r.reason === reason).length
      $('scan').textContent = [
        d.inbox.rows.length + ' chats',
        count('Due for Kipps review') + ' due for Kipps review',
        count('Manual chat') + ' manual',
        count('No recorded reminder consent') + ' missing consent',
        d.inbox.state,
        india(d.inbox.checked),
      ].join(' · ')
      $('inboxRows').replaceChildren()
      for (const item of d.inbox.rows) {
        const tr = el('tr', '')
        for (const value of [
          item.ending,
          india(item.lastInbound),
          item.stage || 'Unrecorded',
          item.consent ? 'Yes' : 'Not verified',
          [item.reason,...(item.blockers || [])].join(' · '),
          item.delivery || '—',
        ])
          tr.append(el('td', value))
        $('inboxRows').append(tr)
      }
    }
    const money = (v) => '₹' + v.toLocaleString('en-IN', { maximumFractionDigits: 2 })
    const when = (t) =>
      t
        ? new Date(t).toLocaleString('en-IN', {
            timeZone: 'Asia/Kolkata',
            dateStyle: 'medium',
            timeStyle: 'short',
          }) + ' IST'
        : '—'
    $('voicePanel').hidden = !d.callbacks?.length
    $('callbacks').replaceChildren()
    for (const item of d.callbacks || []) {
      const row = el('p', ['••' + item.ending, item.product, when(item.requested), item.status.replaceAll('_',' ')].filter(Boolean).join(' · '))
      if (item.status === 'DUE') {
        const button = el('button','Approve callback')
        button.onclick = async () => {
          if (!window.confirm('Start one voice workflow for the requested callback to ••' + item.ending + '?')) return
          button.disabled = true
          try {
            await api('callback', { id:item.id, request:item.request })
            await refresh()
          } catch {
            $('alert').textContent = 'Callback needs review. Check the latest conversation and provider status.'
          }
        }
        row.append(' ', button)
      }
      $('callbacks').append(row)
    }
    const label = (v) =>
      String(v || '')
        .replaceAll('_', ' ')
        .toLowerCase()
    $('products').replaceChildren()
    for (const p of d.products) {
      const tr = el('tr', '')
      for (const v of [
        p.product,
        p.enquiries,
        p.dropped,
        p.orders,
        p.recovered,
        money(p.risk),
        money(p.revenue),
      ])
        tr.append(el('td', v))
      $('products').append(tr)
    }
    if (!d.products.length) $('products').append(el('tr', 'No product enquiries yet.'))
    $('activity').replaceChildren()
    if (!d.queue.length) $('activity').textContent = 'Waiting for new enquiries.'
    for (const s of d.queue) {
      const item = el('details', '')
      item.append(
        el(
          'summary',
          [
            '••' + s.ending,
            s.product || 'New lead',
            s.qty || '',
            label(s.status),
            s.score != null ? 'Priority ' + s.score : '',
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      )
      item.append(
        el(
          'p',
          [
            s.language,
            label(s.phase || s.stage),
              s.missing?.length ? 'Needs '+s.missing.map(label).join(', ') : '',
            label(s.reason),
            s.chatClosed ? 'Chat closed · reminders paused' :
              !s.permission ? 'No reminder permission' :
              s.waitingForSelection ? 'Waiting for material choice' :
              s.reminders >= 2 ? 'Reminder limit reached' :
              s.due ? (d.reminderOwner==='kipps' ? 'Estimated Kipps timer' : 'Reminder scheduled') : 'No active reminder',
            d.simulator && s.reminders ? s.reminders + ' of 2 reminders previewed' : '',
            s.amount ? money(s.amount) + ' at risk' : '',
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      )
      if (s.due) item.append(el('p', 'Local check ' + when(s.due)))
      if (s.next) item.append(el('p', 'Next reorder check ' + when(s.next)))
      if (s.orders)
        item.append(
          el(
            'p',
            [s.orders + ' orders', s.preferred, s.frequency ? s.frequency + ' days between purchases' : '']
              .filter(Boolean)
              .join(' · '),
          ),
        )
      if (s.score)
        item.append(
          el(
            'p',
            Object.entries(s.signals || {})
              .filter(([, v]) => v)
              .map(([k, v]) => k + ' +' + v)
              .join(' · '),
          ),
        )
      if (s.probability != null)
        item.append(
          el('p', 'Historical recovery ' + s.probability + '% of ' + s.sample + ' comparable enquiries'),
        )
      const timeline = el('ol', '')
      for (const e of s.timeline)
        timeline.append(el('li', [when(e.at), label(e.kind), label(e.stage)].filter(Boolean).join(' · ')))
      item.append(timeline)
      $('activity').append(item)
    }
    $('receipts').textContent =
      d.delivery.map((r) => r.n + ' ' + label(r.status)).join(' · ') || 'No verified reminder receipts yet.'
    if (d.templates?.checked)
      $('receipts').append(
        el(
          'p',
          d.templates.approved === null
            ? 'Template check unavailable'
            : d.templates.approved + ' approved templates available to n8n.',
        ),
      )
    if (d.reminderOwner === 'kipps')
      $('receipts').append(el('p', 'Kipps sends quiet reminders. Reorder and restock reminders are previews.'))
    $('review').replaceChildren()
    for (const r of d.reviews)
      $('review').append(el('p', ['••' + r.ending, when(r.at), r.status, label(r.reason)].join(' · ')))
    if (!$('product').childElementCount)
      for (const p of d.catalog) {
        const opt = el('option', p.product + ' · ' + p.stock + ' ' + p.unit)
        opt.value = p.id
        $('product').append(opt)
      }
    $('cards').replaceChildren()
    for (const [label, v] of Object.entries({
      'Attributed revenue': money(d.revenue),
      'Open value at risk': money(d.risk),
      'Negotiations won': d.negotiated
        ? d.won + ' / ' + d.negotiated + ' · ' + Math.round((d.won * 100) / d.negotiated) + '%'
        : '—',
      Retailers: d.retailers,
      'Active enquiries': d.active,
      Abandoned: d.abandoned,
      'Due locally': d.eligible,
      'First sent': d.first,
      'Second sent': d.second,
      'Retailers replied': d.responded,
      'Orders recovered': d.recovered,
      Negotiating: d.negotiations,
      'Awaiting approval': d.approvals.length,
      'Response rate': d.responseRate.toFixed(1) + '%',
      'Recovery rate': d.recoveryRate.toFixed(1) + '%',
    })) {
      const card = el('article', label)
      card.append(el('b', v))
      $('cards').append(card)
    }
    $('funnel').replaceChildren()
    for (const [label, n] of Object.entries({
      Abandoned: d.abandoned,
      Contacted: d.reached,
      Responded: d.returned,
      Recovered: d.recovered,
    })) {
      const row = el('div', ''),
        bar = el('progress', '')
      bar.max = d.abandoned || 1
      bar.value = n
      row.className = 'row'
      row.append(el('span', label), bar, el('b', n))
      $('funnel').append(row)
    }
    $('reasons').textContent =
      Object.entries(d.reasons)
        .map(([k, v]) => k + ' · ' + v)
        .join('    /    ') || 'No drop-offs recorded.'
    for (const message of d.previews) $('reasons').append(el('p', 'Preview · ' + message))
    rows()
    $('queue').replaceChildren()
    if (!d.approvals.length) $('queue').textContent = 'No pending requests.'
    for (const a of d.approvals) {
      const item = JSON.parse(a.details),
        unit = el('input', ''),
        form = el('form', '')
      unit.placeholder = 'Unit price in ₹'
      unit.type = 'number'
      unit.step = '0.01'
      unit.min = String((item.floor || 1) / 100)
      if (item.base) unit.max = String(item.base / 100)
      if (item.offer) unit.value = String(item.offer / 100)
      $('queue').append(
        el(
          'p',
          [
            '••' + (item.ending || '—'),
            item.product,
            item.qty,
            item.confirmation
              ? 'Verify buyer confirmation for ' + money(item.confirmation / 100)
              : 'Requested ' + (item.request || 0) + '%',
            item.floor
              ? 'Permitted ' + money(item.floor / 100) + ' to ' + money(item.base / 100) + ' per unit'
              : '',
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      )
      if (!item.confirmation && item.qty) form.append(unit)
      for (const action of [
        ...(item.confirmation ? ['confirm'] : item.qty ? ['approve'] : []),
        'reject',
        'takeover',
      ]) {
        const b = el(
          'button',
          {
            approve: 'Approve revised quote',
            confirm: 'Record verified sale',
            reject: 'Decline request',
            takeover: 'Take over locally',
          }[action],
        )
        b.type = 'button'
        b.onclick = async () => {
          try {
            if (
              action === 'confirm' &&
              !window.confirm(
                'Record the verified order for ' + money(item.confirmation / 100) + ' and deduct stock once?',
              )
            )
              return
            if (action === 'approve' && (!unit.value || !unit.reportValidity())) return
            const r = await api('decision', {
              id: a.id,
              action,
              reference: item.reference,
              unitPaise: Math.round(Number(unit.value) * 100),
            })
            await refresh()
            $('alert').textContent = 'For manual relay · ' + r.message + ' · CMS ' + r.cms
          } catch (e) {
            $('alert').textContent = e.message
          }
        }
        form.append(b)
      }
      $('queue').append(form)
    }
  } catch (e) {
    $('alert').textContent = e.message
  }
}
$('login').onsubmit = (e) => {
  e.preventDefault()
  token = $('key').value
  refresh()
}
$('filter').onchange = rows
$('refresh').onclick = refresh
$('stockForm').onsubmit = async (e) => {
  e.preventDefault()
  const id = 'receipt-' + $('reference').value
  const quantity = Number($('quantity').value),
    product = $('product').value
  if (!window.confirm('Receive ' + quantity + ' units of ' + product + ' against ' + id + '?')) return
  try {
    const r = await api('decision', { action: 'restock', id, product, quantity })
    $('stockResult').textContent = product + ' · ' + r.stock + ' units in stock'
    $('stockForm').reset()
    $('product').replaceChildren()
    await refresh()
  } catch (err) {
    $('stockResult').textContent = 'Check the receipt reference and quantity.'
  }
}

let busy = false
function materialPicker(catalog) {
  if ($('materials').childElementCount) return
  for (const { product, id } of catalog) {
    const label = el('label', '')
    const input = el('input', '')
    input.type = 'checkbox'
    input.name = 'material'
    input.value = product
    input.id = 'material-' + id
    label.append(input, document.createTextNode(product))
    $('materials').append(label)
  }
}
function selectedMaterials() {
  return Array.from($('materials').querySelectorAll('input:checked'), input => input.value)
}
function updatePicker() {
  const n = selectedMaterials().length
  $('choose').disabled = busy || !n
  $('choose').textContent = n ? 'Continue with ' + n + (n === 1 ? ' material' : ' materials') : 'Choose materials'
}
$('materials').onchange = updatePicker
$('choose').onclick = () => {
  const names = selectedMaterials()
  if (names.length) sendTurn(names.join(', '), true)
}
function showActions(r) {
  const group = $('actions')
  group.replaceChildren()
  const actions = new Set([...(r.choices || []), ...(r.otherItems || [])])
  if (r.permissionRequested) {
    actions.add('Yes')
    actions.add('No')
  }
  if (r.status !== 'OPT_OUT') actions.add('My enquiries')
  for (const label of actions) {
    const button = el('button', label)
    button.type = 'button'
    button.onclick = () => sendTurn(label)
    group.append(button)
  }
}
async function sendTurn(text, picked = false) {
  if (busy || !text.trim()) return
  if (/^confirm order$/i.test(text.trim()) && !window.confirm('Confirm this test order and deduct preview stock?')) return
  busy = true
  $('simControls').disabled = true
  try {
    const r = await api('simulate', {text})
    $('progress').textContent = [
      r.conversationClosed ? 'Chat closed' : r.phase || r.stage,
      r.missing?.length && !r.conversationClosed ? 'Waiting for ' + r.missing[0].replaceAll('_', ' ') : '',
      r.next ? 'Next preview ' + new Date(r.next).toLocaleString() : '',
    ].filter(Boolean).join(' · ')
    const log = $('answer')
    log.append(el('p','You · ' + text),el('p',r.message || r.status || 'No reply'))
    while (log.childElementCount > 40) log.firstChild.remove()
    log.scrollTop = log.scrollHeight
    showActions(r)
    if (picked) for (const input of $('materials').querySelectorAll('input')) input.checked = false
    if ($('turn').value === text) $('turn').value=''
    await refresh()
  } catch (err) {
    $('alert').textContent = err.message
  } finally {
    busy = false
    $('simControls').disabled = false
    updatePicker()
  }
}
$('try').onsubmit = e => {
  e.preventDefault()
  sendTurn($('turn').value)
}
$('printQuote').onclick=async ()=>{
  try{
    const {document}=await api('document',{id:$('documents').value})
    $('paper').textContent=document
    window.print()
  }catch(err){$('printError').textContent=err.message}
}
