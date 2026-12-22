// Source of truth for the WhatsApp templates used by n8n reminders.
// node recovery/templates.js list | doc | enable <all|name...> [--prefix body_]
const fs = require('node:fs')
const codes = ['en', 'hi', 'hinglish']
const kipps = ['English (US)', 'Hindi', 'English (US)']
const footers = ['Reply STOP to opt out', 'बंद करने के लिए STOP लिखें', 'Band karne ke liye STOP likhein']
const samples = {
  name: ['Sharma Traders', 'शर्मा ट्रेडर्स', 'Sharma Traders'],
  product: ['Cement', 'Cement', 'Cement'],
  quantity: ['100', '100', '100'],
}
// Button text comes back as a normal message, so each one must map to a known intent.
const button = {
  QUOTE_REQUEST: ['Get a quote', 'कोटेशन चाहिए', 'Quotation chahiye'],
  PENDING: ['Review order', 'ऑर्डर देखें', 'Order dekhein'],
  PRICE_HIGH: ['Discuss price', 'भाव पर बात', 'Rate par baat'],
  CHANGE: ['Change quantity', 'मात्रा बदलें', 'Quantity badlein'],
  HUMAN: ['Talk to wholesaler', 'मालिक से बात', 'Wholesaler se baat'],
  LATER: ['Remind later', 'बाद में', 'Baad mein'],
  DECLINE: ['Not interested', 'नहीं चाहिए', 'Nahi chahiye'],
}
const N = 'name', P = 'product', Q = 'quantity'
// [strategy, attempt, name, category, when, variables, buttons, English, Hindi, Hinglish]
const rows = [
  ['RESUME_ENQUIRY', 1, 'enquiry', 'MARKETING', 'Product or quantity missing, or only a rate was asked', [N, P],
    ['QUOTE_REQUEST', 'LATER', 'DECLINE'],
    'Hello {{1}}, your enquiry for {{2}} is still open. Tell us the quantity you need and we will check the rate and stock.',
    'नमस्ते {{1}}, {{2}} के लिए आपकी पूछताछ अभी खुली है। कितनी मात्रा चाहिए, बताएं। हम भाव और स्टॉक देख लेंगे।',
    'Namaste {{1}}, {{2}} ke liye aapki enquiry abhi open hai. Kitni quantity chahiye, bata dein. Hum rate aur stock check kar lenge.'],
  ['REMIND', 1, 'quote', 'MARKETING', 'Quote shared, no reply', [N, P, Q],
    ['PENDING', 'PRICE_HIGH', 'CHANGE'],
    'Hello {{1}}, you asked us about {{2}} (quantity {{3}}). Would you like to go ahead, discuss the price or change the quantity?',
    'नमस्ते {{1}}, आपने {{2}} (मात्रा {{3}}) के बारे में पूछा था। आगे बढ़ना है, भाव पर बात करनी है या मात्रा बदलनी है?',
    'Namaste {{1}}, aapne {{2}} (quantity {{3}}) ke baare mein poocha tha. Aage badhna hai, rate par baat karni hai ya quantity badalni hai?'],
  ['DISCUSS_PRICE', 1, 'price', 'MARKETING', 'Customer said the price is high', [N, P, Q],
    ['PRICE_HIGH', 'CHANGE', 'HUMAN'],
    'Hello {{1}}, about the price for {{2}} (quantity {{3}}): what rate would work for you? Share it and we will review it.',
    'नमस्ते {{1}}, {{2}} (मात्रा {{3}}) के भाव के बारे में: आपके लिए कौन सा भाव ठीक रहेगा? बताएं, हम देखेंगे।',
    'Namaste {{1}}, {{2}} (quantity {{3}}) ke rate ke baare mein: aapke liye kaunsa rate theek rahega? Bata dein, hum dekhenge.'],
  ['COUNTER_OFFER', 1, 'offer', 'MARKETING', 'A discount was offered, no reply', [N, P, Q],
    ['CHANGE', 'HUMAN', 'DECLINE'],
    'Hello {{1}}, our revised rate for {{2}} (quantity {{3}}) is in this chat. Reply Accept for an updated quote, or choose an option below.',
    'नमस्ते {{1}}, {{2}} (मात्रा {{3}}) का नया भाव इसी चैट में है। नए कोटेशन के लिए मंजूर लिखें या नीचे से चुनें।',
    'Namaste {{1}}, {{2}} (quantity {{3}}) ka naya rate isi chat mein hai. Naye quotation ke liye Accept likhein ya neeche se chunein.'],
  ['RESUME_ORDER', 1, 'order', 'MARKETING', 'Customer started an order but did not confirm', [N, P, Q],
    ['PENDING', 'CHANGE', 'HUMAN'],
    'Hello {{1}}, your order request for {{2}} (quantity {{3}}) is not confirmed yet. Would you like to review it?',
    'नमस्ते {{1}}, {{2}} (मात्रा {{3}}) का आपका ऑर्डर अभी पक्का नहीं हुआ है। क्या आप उसे देखना चाहेंगे?',
    'Namaste {{1}}, {{2}} (quantity {{3}}) ka aapka order abhi confirm nahi hua hai. Kya aap use dekhna chahenge?'],
  ['CLARIFY_DELIVERY', 1, 'delivery', 'MARKETING', 'Delivery location missing', [N, P],
    ['HUMAN', 'LATER', 'DECLINE'],
    'Hello {{1}}, you asked about delivery for {{2}}. Which city should it go to, or will you pick it up?',
    'नमस्ते {{1}}, आपने {{2}} की डिलीवरी के बारे में पूछा था। किस शहर में भेजना है, या आप खुद लेंगे?',
    'Namaste {{1}}, aapne {{2}} ki delivery ke baare mein poocha tha. Kis city mein bhejna hai, ya aap khud lenge?'],
  ['SCHEDULE_CALLBACK', 1, 'callback', 'UTILITY', 'Customer asked for a reminder at a set time', [N, P],
    ['HUMAN', 'LATER', 'DECLINE'],
    'Hello {{1}}, you asked us to message you at this time about {{2}}. Is now a good time to continue?',
    'नमस्ते {{1}}, आपने {{2}} के बारे में इस समय संदेश भेजने को कहा था। क्या अभी बात कर सकते हैं?',
    'Namaste {{1}}, aapne {{2}} ke baare mein is time message karne ko kaha tha. Kya abhi baat kar sakte hain?'],
  ['RESTOCK_NOTIFICATION', 1, 'restock', 'UTILITY', 'Requested stock alert, item is back', [N, P],
    ['QUOTE_REQUEST', 'LATER', 'DECLINE'],
    'Hello {{1}}, you asked for a stock alert. {{2}} is available again. Would you like a fresh quote?',
    'नमस्ते {{1}}, आपने स्टॉक की सूचना मांगी थी। {{2}} फिर से उपलब्ध है। क्या नया कोटेशन चाहिए?',
    'Namaste {{1}}, aapne stock alert maanga tha. {{2}} phir se available hai. Kya naya quotation chahiye?'],
  ['REPLENISH', 1, 'reorder', 'MARKETING', 'Opted-in customer is due to buy again', [N, P],
    ['QUOTE_REQUEST', 'LATER', 'DECLINE'],
    'Hello {{1}}, you asked for a reorder reminder. Do you need more {{2}}? We can check the current rate and stock.',
    'नमस्ते {{1}}, आपने दोबारा ऑर्डर की याद दिलाने को कहा था। क्या और {{2}} चाहिए? हम आज का भाव और स्टॉक देख सकते हैं।',
    'Namaste {{1}}, aapne reorder reminder maanga tha. Kya aur {{2}} chahiye? Hum aaj ka rate aur stock check kar sakte hain.'],
  ['RESUME_ENQUIRY', 2, 'final', 'MARKETING', 'Second and last reminder for every case', [N, P],
    ['HUMAN', 'LATER', 'DECLINE'],
    'Hello {{1}}, this is our last reminder about {{2}}. Should we continue, message you later or close the enquiry?',
    'नमस्ते {{1}}, {{2}} के बारे में यह हमारा आखिरी संदेश है। आगे बढ़ें, बाद में बात करें या पूछताछ बंद करें?',
    'Namaste {{1}}, {{2}} ke baare mein yeh hamara aakhri message hai. Aage badhein, baad mein baat karein ya enquiry close karein?'],
]
const templates = rows.flatMap(([strategy, attempt, slug, category, when, variables, buttons, ...bodies]) =>
  bodies.map((body, lang) => ({
    key: strategy + '_' + lang + '_' + attempt,
    name: 'matrix_' + slug + '_' + codes[lang],
    strategy, attempt, lang, category, when, variables, body,
    language: kipps[lang],
    footer: footers[lang],
    samples: variables.map((v) => samples[v][lang]),
    buttons: buttons.map((intent) => ({ intent, text: button[intent][lang] })),
  })),
)
// Names must be APPROVED in Kipps first. ready() still checks the live status before every send.
function mapping(names = templates.map((t) => t.name), prefix = '') {
  const unknown = names.filter((n) => !templates.some((t) => t.name === n))
  if (unknown.length) throw Error('Unknown template: ' + unknown.join(', '))
  return Object.fromEntries(
    templates.filter((t) => names.includes(t.name)).map((t) => [
      t.key,
      { name: t.name, approved: true, variables: Object.fromEntries(t.variables.map((v, i) => [prefix + (i + 1), v])) },
    ]),
  )
}
function doc() {
  const out = ['# WhatsApp templates to create in Kipps', '',
    'Generated by `node recovery/templates.js doc`. Copy each block exactly. ' + templates.length + ' templates: 10 situations in 3 languages.', '']
  for (const t of templates) {
    if (t.lang === 0) out.push('## ' + t.strategy + (t.attempt === 2 ? ' (second reminder)' : ''), '', t.when + '. Category: **' + t.category + '**', '')
    out.push('### `' + t.name + '`', '', '- Language: ' + t.language + (t.lang === 2 ? ' (Hinglish has no separate option)' : ''),
      '- Header: none', '- Body:', '', '```text', t.body, '```', '',
      '- Variable samples: ' + t.variables.map((v, i) => '`{{' + (i + 1) + '}}` = ' + t.samples[i] + ' (' + v + ')').join(', '),
      '- Footer: `' + t.footer + '`', '- Quick reply buttons: ' + t.buttons.map((b) => '`' + b.text + '`').join(', '), '')
  }
  return out.join('\n')
}
module.exports = { templates, mapping, doc }
if (require.main === module) {
  const [command = 'list', ...args] = process.argv.slice(2)
  if (command === 'doc') {
    fs.writeFileSync('KIPPS_TEMPLATES.md', doc())
    console.log('Wrote KIPPS_TEMPLATES.md')
  } else if (command === 'enable') {
    const at = args.indexOf('--prefix')
    const prefix = at < 0 ? '' : args.splice(at, 2)[1] || ''
    if (!args.length) throw Error('Give all, or the approved template names')
    const line = 'TEMPLATES=' + JSON.stringify(mapping(args[0] === 'all' ? undefined : args, prefix))
    const text = fs.readFileSync('.env', 'utf8')
    if (!/^TEMPLATES=.*$/m.test(text)) throw Error('TEMPLATES is missing in .env')
    fs.writeFileSync('.env', text.replace(/^TEMPLATES=.*$/m, () => line))
    console.log('Saved to .env. Only templates that Kipps reports as APPROVED will be sent.')
  } else for (const t of templates) console.log(t.name.padEnd(28), t.category.padEnd(10), t.key)
}
