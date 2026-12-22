# Running sales recovery

## Check a chat

Open [Sales recovery](http://localhost:5680) and use the local operator key. The inbox shows the last four digits, last visible buyer message, recorded consent, CMS stage, last delivery state and the first reason a chat cannot proceed. A chat can have multiple blockers. A due chat is a candidate for review. Kipps does not expose its internal timer here. A delivery flag on a regular reply cannot prove a reminder was delivered.

Run these checks from the project root.

```powershell
docker compose ps
node recovery/admin.js matrix-decision stats
node recovery/admin.js probe readiness
node recovery/demo.js
```

The demo uses an in-memory database, a simulated clock and simulated provider responses. It never contacts a customer. It exercises 100 bags of cement, two reminders, a 10% request, the 5% limit, an accepted ₹332.50 unit price, separate buyer confirmation and a verified ₹33,250 sale. The dashboard uses its own database and never imports demo results.

## Choose a single sender

| Setting | Kipps quiet reminders | n8n template reminders |
| --- | --- | --- |
| REMINDER_OWNER | kipps | n8n |
| LIVE_SEND | false | true only after verification |
| KIPPS_QUIET_DISABLED | false | true after disabling the agent timer |
| Timing | Two minutes apart, maximum two | Stage-specific, maximum two |
| Stock and reorder | Local previews | Require separate permission and an approved template |

The agent's normal replies and quiet reminders run in Kipps. Enable Automatic for an unassigned conversation. Leave staff-managed chats with staff. Record explicit reminder permission. Set the [agent instructions](../sales/kipps-prompt.txt) and [quiet prompt](kipps-quiet.txt). Keep the final line “Matrix follow-up” in native reminders. The observer matches that line on AI messages or a provider follow-up type, then reconciles the provider ID and status. Visibility depends on the messages the API returns. Extra unmarked replies are left unattributed.

Use the sender-scoped manage_contact tool. Allow first_name, last_name, business_name, city, sales_stage, whatsapp_consent, reengagement_status, product_required, required_quantity, preferred_product, preferred_language, preferred_contact_time, last_order_date, reorder_consent, restock_consent and pending_offer. Give the model instructions to treat backend estimates and purchase history as read-only. The engine enforces stock, pricing and confirmation independently of the model.

## Turn on the observer

The default AGENT_SCOPE=test keeps the transactional path restricted to TEST_PHONE. To process new chats across one authorized agent, set SYNC_CMS=true, AGENT_ID, FIELD_KEY=name, AGENT_SCOPE=all and GROWTH_START to a fresh UTC ISO timestamp. Keep that timestamp on restart. Set REORDER_OPT_IN=true only to enable the additional check for individual reorder permission. Apply configuration with `docker compose up -d --no-deps --force-recreate recovery`.

Workflow B starts a check every 15 seconds. Inbox scans run at least 30 seconds apart after completion. Unchanged CMS summaries can remain cached for five minutes. Exact phone and agent matching, provider IDs, a start time and a five-minute freshness limit prevent most stale replay. Opt-outs and declines still take precedence. If a conversation is ambiguous, paused or missing text, inspect Kipps. The API may return only the latest messages. Polling cannot guarantee capture of every historical turn.

The existing synchronous API function remains a separate path. An unavailable quotation webhook can interrupt written quote creation even while the inbox observer and native reminders work. An estimate in pending_offer does not mean a written quotation was issued. Keep the editor, dashboard and private transport endpoints off the public internet.

## Timing, pricing and stock

| Event | Demo | Production |
| --- | --- | --- |
| Material or quantity missing | 1 min | 30 min |
| Quote, delivery or price discussion | 2 min | 120 min |
| Order confirmation pending | 3 min | 240 min |
| Second reminder | 2 min | 720 min |
| Stock receipt with permission | 1 min | 30 min |
| Reorder with permission | 5 min | Median purchase interval for that product |

The n8n schedule uses India time, all-day eligibility by default (QUIET_END=0 and QUIET_START=24), preferred contact time, explicit pauses and quote expiry. A requested callback without a time stays paused. Demo intervals are for preview. Use MODE=production before enabling customer-facing n8n sending. Configure TEMPLATES with the strategy, language index (English 0, Hindi 1, Hinglish 2) and attempt, such as REMIND_0_1. The matching name, language, variables and approval must be checked against actual provider data. A send without a reliable receipt goes to review. Reconcile it before considering retries.

Only confirmed local orders contribute to average order value, lifetime revenue and preferred product. Production reorder timing needs three distinct purchase days for the same product and explicit permission. Receive inventory with a unique shipment reference. Repeating an identical receipt leaves stock unchanged. Use separate permissions for restock and refill alerts. The older independent CSV sales workflow does not update the recovery service's inventory.

For a price exception, check the customer's request, then approve a price within the displayed bounds, decline or assign it to staff. Taking over locally pauses the local timer. Use Manual in Kipps for a live staff conversation. Decisions are dashboard-only. Relay the result in the chat. In the observed path, a buyer's explicit Confirm Order creates a verification task. Compare the exact product, quantity and total before recording a sale. The server rechecks the latest buyer message, quote, expiry and stock. Accept and numeric menu choices cannot deduct inventory.

Set OBSERVED_QUOTE_REMINDERS=true to let n8n remind observed customers who received an estimate. The message omits the amount, and templates with an amount variable stay blocked.

## Reading results

- Priority combines product, quantity, available quote, repeat history, negotiation or pending confirmation, and consent. The dashboard shows each contribution. The historical rate uses other closed, reached enquiries with the same drop-off reason and appears only with at least ten examples.
- Open value at risk uses unfinished, inactive enquiries with an unexpired estimate, excluding approvals and staff takeovers. Previews never count as sent.
- Attribution requires accepted outreach, a subsequent response and a confirmed order in the same enquiry within the configured window. It does not establish incremental revenue. Delivery summaries distinguish provider acceptance, delivery, read and failure when those events are visible.
