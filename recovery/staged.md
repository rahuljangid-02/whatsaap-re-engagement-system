# Staged sales

## Isolated preview
Run from matrix-next with Node 24 and Docker Desktop.

    node recovery/sandbox.js
    docker compose up -d recovery
    node recovery/isolated.js

Open http://127.0.0.1:15680 using the operator key from this worktree's .env. The preview binds only to loopback. It uses synthetic inventory, local SQLite, a 15-second timer, and no provider. Do not enter real customer information. The preview chat uses one synthetic sender and preserves its state across restarts. A confirmed order consumes preview inventory. The dashboard lists the latest 25 saved quotation snapshots. Select a reference and use Print / Save PDF. Saving a PDF uses the browser print dialog.

Try "Quote 100 bags cement", then "business", "delivery", "Company: ABC Traders, City: Jaipur, Address: 42 Industrial Area", "302001", and "Create quote". When asked about follow-ups, answer Yes or No. With saved permission the system schedules reminders automatically after the agent reply. No message command is needed. Try "10% discount", "Accept", then review again. "Change quantity" clears an offer. "Confirm order" is separate. STOP persists. Use the in-memory test scripts for repeatable clean scenarios.

## Deployment boundary
Use workflow 12 for staged conversations. Workflow 11 is a legacy, independent CSV calculator. Never route a staged conversation through both. Workflow 12 forwards the authenticated event into the recovery service. It shares SQLite stock, quotes, orders, approvals and scheduled reminders. Products and rates load on service startup. Inventory CSV seeds missing products only. Receive new stock through the dashboard. The existing observer in all-agent mode remains read-oriented and does not enforce the direct conversation stages.

Set STAGED_SALES=true, SYNC_CMS=true, AGENT_SCOPE=test, AGENT_ID, TEST_PHONE and a fresh POLL_AFTER for a separate consenting test agent. Leave LIVE_SEND=false. Install the fields in mapping.json, including the text fields journey_phase, missing_fields, contact_name, billing_type and fulfilment. Keep the existing sales_stage options. Detailed addresses, PIN and GSTIN belong to the enquiry. Messages can include customer details, so restrict access to CRM, database, logs and workflow execution history.

Configure inbound and Kipps credential IDs and the internal bridge for the isolated n8n instance. Back up workflows before using install.js --deploy. Recreate the service after changing environment or code. Bind only the restricted gateway to an authenticated HTTPS endpoint. The required function is matrix_inbound, POST /webhook/matrix-inbound with X-Kipps-Secret. Configure the staged-agent.txt prompt. Verify the platform actually supplies sender phone, inbound message ID and original timestamp. A text-only function cannot identify the buyer. If metadata is unavailable keep the integration disabled. The engine rejects a mismatched latest message.

Example synthetic payload

    {"phone":"+12025550131","event_id":"fixture-1","timestamp":"2026-12-19T05:00:00Z","text":"Quote 100 bags cement for ABC Traders pickup","details":{"business_name":"ABC Traders"}}

The provider's successful outbound reply must include the quote reference. An absent or failed receipt leaves the quote saved locally. A synchronous tool response alone does not establish delivery. Check the next poll and CMS readback. A saved refusal must be updated through verified contact permission before reminders can resume. The preview never proves a live send. The engine checks incoming sender history before each synchronized turn. For a first message, recent catalog mentions from the verified buyer are hints, never evidence of an issued quote, consent or an order. Stored enquiries use their own quantities, approvals and issued references.

Choose one reminder owner. With n8n, disable the native timer, verify approved template mappings, configure quiet hours and test permission. Keep delivery off until the test contact, CMS, template status and callback behavior are verified. With Kipps, leave LIVE_SEND=false and use kipps-quiet.txt. Verify provider-side cancellation separately. Do not enable broad scope for the direct staged path.

For rollback, stop only the matrix-next Compose project. Back up its database before changing modes. STAGED_SALES=false selects the legacy direct handler. Use separate storage for legacy and staged sessions.

## Local n8n integration check
With the isolated Compose project running, use `node recovery/import-preview.js` on initial setup. This imports local-only credentials and replaces the three matching Matrix workflows in the preview instance. It publishes inbound and decision webhooks. Keep the scheduler inactive because the preview server already runs the timer. Wait until the import exits and /healthz/readiness returns ok.

Run `node recovery/webhook-test.js` to exercise the loopback webhook using synthetic contact +12025550139. This saves one quotation and closes the synthetic enquiry. The preview secret stays in the ignored .env. Never expose the editor or preview webhook to the internet. Production requires separate provider credentials and a verified sender.

## Selecting materials

The isolated chat lets a buyer tick several materials, submit them together, and switch between unfinished enquiries by name. Prices, approval and orders stay separate for each material. Text like "Cement and PVC Pipe" works without a form. Use My enquiries to resume an item. Only a quantity question expects a numeric quantity. Never use a number as a menu, approval or order command.

For WhatsApp, import sales/product-picker.flow.json into the Meta Flow editor for the connected number. Validate and publish it there, then choose the published form in a Kipps WhatsApp Flow message node. Capture the response in flow_response. The built-in multi-select input instead requires typed numbers. A plain AI message only supports named replies. Keep this fallback until the form response is verifiably routed to workflow 12.

The parser accepts the original JSON message containing materials as a list of catalog IDs and an optional flow_token. It rejects unknown product IDs and extra fields. Check that Kipps exposes this exact text, the sender, message ID and timestamp in both the incoming event and conversation history before switching. Never synthesize message identity or silently replace the original message with a transform. If Kipps exposes a different format, use named text pending a verified adapter.

Run node recovery/dashboard-test.js with jsdom 26 available on NODE_PATH for the isolated UI smoke test. This uses an in-memory database with no external network.

## Requested voice callbacks

"Call me tomorrow at 3 pm" records a separate callback request. If the time is missing the agent asks for one. This pauses chat reminders. The dashboard shows the masked number and requested time in India. A newer buyer message invalidates the previous request. A missed WhatsApp reminder never starts a call.

To test against a real provider, configure a dedicated Kipps campaign with an API webhook trigger and an outbound phone call node using a configured voice agent and registered caller number. Map phone to the recipient. Store VOICE_WEBHOOK and VOICE_API_KEY outside Git. Only set VOICE_ENABLED=true for an authorized test with SYNC_CMS=true, STAGED_SALES=true, AGENT_SCOPE=test, the correct AGENT_ID and one verified TEST_PHONE. This setting is independent of WhatsApp LIVE_SEND. Leave it disabled for simulation.

Refresh the operator dashboard at the requested time. Staff can approve once within five minutes. The service verifies the latest sender message, manual mode and contact stage before submitting the phone to the configured Kipps HTTPS endpoint. SUBMITTED only means the provider accepted the HTTP request. Check the campaign for the call outcome. SUBMITTING or CHECK_PROVIDER requires manual inspection and cannot be retried automatically. Cancellation after submission must be checked with the provider.

## Three-field sales function

POST /webhook/sales accepts product, quantity and billing. Configure SALES_HEADER_HASH with the SHA-256 digest of the dedicated function header. Leave blank to disable. Rotate both together. This route uses the local stock snapshot. It cannot identify a sender or write CRM stages, orders or reminders. Never use it as proof of delivery. The agent checks buyer approval. The server checks a 15-minute review_id, item, quantity and total. Retry an identical approved payload only with its original token. Generated documents live in sales_reviews in SQLite. The separate matrix-inbound endpoint still requires verified provider metadata.
