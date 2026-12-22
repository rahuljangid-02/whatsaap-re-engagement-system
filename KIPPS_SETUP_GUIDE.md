# Kipps setup guide: kya karna hai, step by step

Code local par taiyar hai. Is guide se use asli Kipps account aur WhatsApp se jodna hai. Saare commands project folder `matrix-next` mein PowerShell se chalao.

Nishaan:

- 📘 = Kipps ke official docs mein likha hai
- ⚠️ = docs mein nahi mila, apne account mein dekhkar confirm karo

**Matrix Next** ? Staged sales ke liye [staged guide](recovery/staged.md) aur [function definitions](sales/kipps-functions.json) use karo. Neeche ka quotation setup standalone CSV mode ke liye hai (STAGED_SALES=false, SALES_HEADER_HASH khaali). Existing .env ko overwrite mat karo. EDITOR_PORT, DASH_PORT aur GATE_PORT set hain to neeche diye default ports ki jagah unki values use karo. Workflow deploy se pehle backup lo.

## 0. Naye laptop par pehli baar

1. [Node.js 24](https://nodejs.org) aur [Docker Desktop](https://www.docker.com/products/docker-desktop/) install karo, phir Docker Desktop kholo.
2. ZIP extract karo aur us folder mein PowerShell kholo.
3. Nayi private `.env` banao (ZIP mein jaanbujhkar nahi hai):

   ```powershell
   node recovery/install.js
   ```

4. Check karo ki code sahi chal raha hai:

   ```powershell
   node recovery/templates-test.js
   ```

   6 `PASS` lines aani chahiye.

5. System start karo. Pehli baar n8n download hoga (lagbhag 1 GB):

   ```powershell
   docker compose up -d
   ```

## 1. Pehle ek raasta chuno

| | Raasta A: Kipps quiet follow-up | Raasta B: n8n + templates |
|---|---|---|
| Message kaun bhejta hai | Kipps khud | Ye project, n8n ke through |
| Template approval | 24 ghante ke andar nahi chahiye | Zaroori, Meta approve karta hai |
| 24 ghante ke baad message | Nahi ja sakta | Ja sakta hai |
| Setup | Kam | Zyada |
| Docs | ⚠️ Setting public docs mein nahi hai. Team ne ise apne account mein dekha tha | 📘 Templates documented hain |

**Jaldi ho to A. Poora system dikhana ho to B.** Dono ek saath kabhi ON mat karo, warna customer ko double message jayenge.

Section 2 dono ke liye hai. Phir A ke liye section 3, B ke liye section 4 se 6.

## 2. Account ki taiyari (dono raaston ke liye)

### 2.1 WhatsApp number jodo 📘

1. Kipps mein **Integrations → WhatsApp Business** kholo.
2. **Login with Facebook** (ya **Integrate**) dabao, Business Account chuno aur number verify karo.
3. Agent ke **Profile** page par ye check karo:
   - **Account Mode**: `LIVE`
   - **Account Status**: `APPROVED`
   - `PENDING` ho to **Refresh Status** dabao.
4. Template bhejne ke liye credit chahiye. WhatsApp Business card par **Add Payment** dekho. Payment account ka owner khud kare.

### 2.2 Kipps support ko message

Team ke notes ke hisaab se 18 Dec ko account mein `whatsapp_features_active=false` tha. Support ko ye bhejo:

> Hi, please confirm whether WhatsApp features are active for our account (`whatsapp_features_active` was false on 18 December). Also confirm:
> 1. Where is the quiet follow-up setting on a WhatsApp agent, and is it enabled for us?
> 2. In `POST /integrations/external/whatsapp/send-template/`, what key names does `parameters` expect for body variables {{1}}, {{2}}, {{3}}?
> 3. Does the templates list API return `status` as APPROVED?

### 2.3 Test agent

1. Production agent ko mat chhedo. Alag test agent use karo. Ek number ek hi agent se judta hai. 📘
2. Agent ke main prompt mein [sales/legacy-kipps-prompt.txt](sales/legacy-kipps-prompt.txt) ka poora text daalo aur **Save** karo. Save lagne mein 60 second tak lag sakte hain. 📘
3. ⚠️ Prompt `manage_contact` naam ka tool use karta hai. Public docs ki built-in list mein ye naam nahi hai.
   - Agar aapke account mein hai, to uske instructions mein [sales/contact-function.txt](sales/contact-function.txt) daalo.
   - Nahi hai to support se poocho. Tab tak contact ke fields haath se bharne honge.

### 2.4 Custom fields (47)

Contacts mein ye fields chahiye. List aur type [recovery/mapping.json](recovery/mapping.json) mein hain. Sirf organisation admin field bana sakta hai. 📘

- **Haath se:** **Contacts → Custom Fields → Add Custom Field**
- **Apne aap:** section 4 poora karne ke baad 4.6 wala command chalao

Raasta A ke liye kam se kam ye 8 banao:

| Field | Type | Options |
|---|---|---|
| `whatsapp_consent` | Boolean | |
| `sales_stage` | Single Select | NEW_LEAD, QUALIFIED, QUOTATION_SENT, NEGOTIATING, APPROVAL_PENDING, FOLLOW_UP_PENDING, ORDER_CONFIRMED, LOST |
| `reengagement_status` | Text | |
| `business_name` | Text | |
| `city` | Text | |
| `product_required` | Text | |
| `required_quantity` | Number | |
| `preferred_language` | Single Select | English, Hindi, Hinglish |

### 2.5 Consent aur chat mode

1. Customer ne reminder ke liye haan kaha ho, tabhi `whatsapp_consent` true karo.
2. Inbox mein chat kholo → **Details & Settings** → **Manual Reply Mode** OFF rakho. 📘 Manual chat mein AI ruk jata hai, aur ye project bhi follow-up nahi bhejta.

## 3. Raasta A: Kipps quiet follow-up

1. ⚠️ Test agent ki settings mein quiet follow-up dhoondho. Na mile to support se poocho.
   - **End Conversation After Inactivity** alag cheez hai. Wo sirf chat band karta hai, message nahi bhejta. 📘
2. Setting: **ON**, delay **2 minute**, maximum **2**.
3. Follow-up prompt mein [recovery/kipps-quiet.txt](recovery/kipps-quiet.txt) ka poora text daalo.
   - Aakhri line `Matrix follow-up` mat hatana. Dashboard isi se follow-up pehchanta hai.
4. `.env` mein ye hona chahiye (abhi yahi set hai):

   ```text
   REMINDER_OWNER=kipps
   LIVE_SEND=false
   ```

5. Section 7 ke hisaab se test karo.

Dashboard par Kipps ke bheje follow-up bhi dekhne hain to section 4 karo, phir `.env` mein `SYNC_CMS=true`, `AGENT_ID`, `AGENT_SCOPE=all` aur `GROWTH_START` (abhi ka UTC time) bharo. ⚠️ Ye us agent ke saare naye chats padhega aur contacts update karega, isliye sirf test agent par karo.

## 4. Raasta B: local system ko Kipps se jodo

### 4.1 Start karo

```powershell
docker compose up -d
```

n8n: http://localhost:5678 (pehli baar owner account aap khud banao). Dashboard: http://localhost:5680, key `.env` ki `OPERATOR_KEY`.

### 4.2 Kipps API key 📘

Kipps → **Developer → Access Developer Tools** → key copy karo. Poori key sirf ek baar dikhti hai. Kisi chat ya GitHub par mat daalna.

### 4.3 n8n mein 2 credentials banao

n8n → **Credentials → Create → Header Auth**:

| Credential | Name (header) | Value |
|---|---|---|
| Kipps API | `Authorization` | `Api-Key AAPKI_KEY` |
| Matrix incoming | `X-Kipps-Secret` | Koi lamba random password |

Dono credential kholkar browser ke URL se uski ID copy karo.

### 4.4 IDs `.env` mein bharo

```text
KIPPS_CREDENTIAL_ID=...
INBOUND_CREDENTIAL_ID=...
AGENT_ID=...            # Kipps ke test agent ki UUID
SYNC_CMS=true
AGENT_SCOPE=test
TEST_PHONE=+91XXXXXXXXXX
TEST_CONSENT=true       # sirf apne number ke liye
POLL_AFTER=2026-12-23T04:00:00Z   # abhi ka UTC time
LIVE_SEND=false
```

`#` ke baad wale notes `.env` mein mat likhna. `AGENT_SCOPE=test` se sirf aapka number process hoga.

### 4.5 Workflows lagao

```powershell
node recovery/install.js --deploy
```

```powershell
docker compose up -d --force-recreate recovery
```

Pehla command quotation tool sameet 5 workflows (standalone mode, Gemini ke bina) lagata hai aur scheduler chalu karta hai. Uske baad 20 second ruko. `webhook is not registered` aaye to:

```powershell
docker compose restart n8n
```

### 4.6 Fields banao aur connection check karo

⚠️ Pehle do command Kipps account mein fields banate hain:

```powershell
New-Item -ItemType File .recovery/add-growth-fields
```

```powershell
node recovery/admin.js probe growth
```

`mismatch: []` aana chahiye. Phir connection check:

```powershell
node recovery/admin.js probe readiness
```

### 4.7 Quotation tool Kipps se jodo

1. Port **5681** ko HTTPS tunnel se public karo. **5678 (n8n) aur 5680 (dashboard) kabhi public mat karna.** 5681 sirf do secret-wale endpoints aage bhejta hai.
2. Agent → **Functions → + Add Function → API Function** 📘

| Setting | Value |
|---|---|
| Function Name | `process_sales_enquiry` |
| Description | Check price and stock, or create an approved quotation |
| Method | `POST` |
| URL | `https://AAPKA-TUNNEL/webhook/sales` |
| Header | `X-Kipps-Secret` = 4.3 wala password (⚠️ header box ka naam docs mein nahi hai) |
| `product` | string, required |
| `quantity` | integer, required |
| `billing` | string, optional |

Kipps kehta hai response 5 second se kam mein aana chahiye. 📘 Computer aur tunnel dono ON rehne chahiye.

## 5. Raasta B: templates banao

Poora text, sample values, footer aur buttons copy karne ke liye: **[KIPPS_TEMPLATES.md](KIPPS_TEMPLATES.md)**

| Kab jata hai | English | Hindi | Hinglish | Category |
|---|---|---|---|---|
| Product ya quantity baaki | `matrix_enquiry_en` | `matrix_enquiry_hi` | `matrix_enquiry_hinglish` | MARKETING |
| Quote ke baad jawab nahi | `matrix_quote_en` | `matrix_quote_hi` | `matrix_quote_hinglish` | MARKETING |
| Price zyada laga | `matrix_price_en` | `matrix_price_hi` | `matrix_price_hinglish` | MARKETING |
| Discount diya, jawab nahi | `matrix_offer_en` | `matrix_offer_hi` | `matrix_offer_hinglish` | MARKETING |
| Order adhoora | `matrix_order_en` | `matrix_order_hi` | `matrix_order_hinglish` | MARKETING |
| Delivery city baaki | `matrix_delivery_en` | `matrix_delivery_hi` | `matrix_delivery_hinglish` | MARKETING |
| Customer ne time diya tha | `matrix_callback_en` | `matrix_callback_hi` | `matrix_callback_hinglish` | UTILITY |
| Stock wapas aaya | `matrix_restock_en` | `matrix_restock_hi` | `matrix_restock_hinglish` | UTILITY |
| Dobara order ka time | `matrix_reorder_en` | `matrix_reorder_hi` | `matrix_reorder_hinglish` | MARKETING |
| Doosra aur aakhri reminder | `matrix_final_en` | `matrix_final_hi` | `matrix_final_hinglish` | MARKETING |

**Time kam ho to pehle ye 6 banao:** `matrix_quote_*` aur `matrix_final_*`. Phir `matrix_enquiry_*`.

Har template ke liye 📘:

1. Agent → **Template** tab → **+ Create Template**. Tab tabhi dikhta hai jab WhatsApp Settings mein number chuna ho.
2. Category chuno → **Start from scratch** → **Continue**.
3. Name aur language daalo. Hinglish ke liye **English (US)** chuno.
4. Body paste karo. `{{1}}`, `{{2}}` waise hi rehne do.
5. **Variable samples** bharo.
6. Footer aur **Quick reply** buttons daalo. Button ka text badalna mat, code usi text ko samajhta hai.
7. **Continue → Submit for review → Submit**.
8. Baad mein **Sync with Meta** dabakar status dekho. Sirf `APPROVED` wale bhej sakte ho.

Meta UTILITY ko MARKETING bana de to bhi chalega. Team ka purana `matrix_quote_followup_en` Pending tha. Code ab `matrix_quote_en` use karta hai.

## 6. Raasta B: live karo

1. ⚠️ Pehle check karo ki Kipps variables ko kis naam se maangta hai. Ye docs mein nahi hai:

   ```powershell
   node recovery/admin.js inspect
   ```

   `.recovery/discovery.json` mein template ke `fields` dekho.

2. Approved templates chalu karo:

   ```powershell
   node recovery/templates.js enable matrix_quote_en matrix_final_en
   ```

   Sab approve ho gaye hon to `enable all`. Agar field ka naam `1` ki jagah jaise `body_1` ho, to aakhir mein `--prefix body_` lagao. Har baar poori list do, purani list replace ho jaati hai.

3. Kipps ka quiet follow-up **OFF** karo aur page reload karke confirm karo.
4. `.env` mein:

   ```text
   REMINDER_OWNER=n8n
   KIPPS_QUIET_DISABLED=true
   LIVE_SEND=true
   ```

5. Lagao:

   ```powershell
   docker compose up -d --force-recreate recovery
   ```

`MODE=demo` mein pehla reminder 1 se 3 minute mein jata hai. Asli customers ke liye `MODE=production` rakho (30 minute se 4 ghante, doosra 12 ghante baad).

## 7. Apne number se test karo

9 se 20 IST ke liye QUIET_END=9 aur QUIET_START=20 rakho. Is workspace mein 24 aur 0 se overnight blackout band hai.

| # | WhatsApp par bhejo | Kya hona chahiye |
|---|---|---|
| 1 | `100 bags cement` | AI ₹35,000 ka estimate de |
| 2 | Kuch mat likho | Kuch minute mein pehla reminder |
| 3 | Kuch mat likho | Doosra reminder, uske baad koi nahi |
| 4 | `100 cement chahiye`, reminder ke baad `Rate par baat` | Price ki baat shuru ho |
| 5 | `10% discount` | ₹332.50 per bag, yaani maximum 5% |
| 6 | `Accept`, phir `Confirm Order` | Staged mode mein review aur confirmation check karo. Observed chat mein staff verification chahiye |
| 7 | `Reminder band karo` | Uske baad koi reminder nahi |

Test 7 sabse aakhir mein karo. Uske baad us number par reminder band rehte hain, jab tak aap contact mein consent aur `reengagement_status` khud theek na karo.

## 8. Reminder nahi aaya?

```powershell
node recovery/admin.js matrix-decision stats
```

`reminderBlocks` aur dashboard ka **Follow-up check** column wajah batate hain.

| Wajah | Kya karo |
|---|---|
| `consent missing` | `TEST_CONSENT=true` aur contact mein `whatsapp_consent` true |
| `manual` / Manual chat | Manual Reply Mode OFF karo |
| `Kipps quiet reminder setting unverified` | Quiet follow-up OFF karke `KIPPS_QUIET_DISABLED=true` |
| `no approved templates configured` | Section 6 ka step 2 |
| `different agent` | `AGENT_ID` galat hai |
| `stale history` | 5 minute se purana message hai, naya bhejo |
| Attempt `REVIEW` mein hai | Kipps ne pakka jawab nahi diya. Inbox mein dekho message gaya ya nahi, seedha dobara mat bhejo |
| Kuch bhi nahi dikh raha | Quiet hours check karo. n8n mein "Matrix B" published hai? |

## 9. Turant band karna ho

`.env` mein `LIVE_SEND=false` karo, phir:

```powershell
docker compose up -d --force-recreate recovery
```

Raasta A ke liye Kipps mein quiet follow-up OFF karo.

## 10. Saare customers par chalane se pehle

- [ ] Apne number par section 7 ke saare test pass
- [ ] "Stop" ke baad koi message nahi gaya
- [ ] Sirf ek raasta ON hai
- [ ] `MODE=production`
- [ ] Consent sirf unka true hai jinhone haan kaha
- [ ] Phir `AGENT_SCOPE=all` aur `GROWTH_START` = abhi ka UTC time

`AGENT_SCOPE=all` agent ke saare naye chats process karta hai aur unke contacts badalta hai.

## Kya test hua, kya nahi

**Nakli data aur nakli Kipps par pass:** 30 templates, dono reminders, 2 ki limit, teeno bhashaon mein opt-out, consent, manual chat, discount limit, staff approval, order, stock, quotation tool, 47 fields, dashboard login, `--deploy` command.

**Asli account par abhi check karna baaki:** Kipps ka quiet follow-up, `manage_contact`, template variables ke naam, Meta approval, asli delivery, Gemini (optional), aur tunnel.

Sources: [Templates](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/templates) · [API function](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/function-call/api-function) · [Profile](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/profile) · [Settings](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/whatsapp-settings) · [Inbox](https://docs.kipps.ai/whatsapp-inbox) · [Custom fields](https://docs.kipps.ai/contacts/custom-fields) · [Developer API](https://docs.kipps.ai/developer-api)
