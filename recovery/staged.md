# Staged sales

## Isolated preview
Run from matrix-next with Node 24 and Docker Desktop.

    node recovery/sandbox.js
    docker compose up -d recovery
    node recovery/isolated.js

Open http://127.0.0.1:15680 using the operator key from this worktree's .env. The preview binds only to loopback. It uses synthetic inventory, local SQLite, a 15-second timer, and no provider. Do not enter real customer information. The preview chat uses one synthetic sender and preserves its state across restarts. A confirmed order consumes preview inventory. The dashboard lists the latest 25 saved quotation snapshots. Select a reference and use Print / Save PDF. Saving a PDF uses the browser print dialog.

Try "Quote 100 bags cement", then "business", "delivery", "Company: ABC Traders, City: Jaipur, Address: 42 Industrial Area", "302001", and "Create quote". Use "Reminders yes" separately to allow preview reminders. Try "10% discount", "Accept", then review again. "Change quantity" clears an offer. "Confirm order" is separate. STOP persists. Use the in-memory test scripts for repeatable clean scenarios.

## Deployment boundary
Use workflow 12 for staged conversations. Workflow 11 is a legacy, independent CSV calculator. Never route a staged conversation through both. Workflow 12 forwards the authenticated event into the recovery service. It shares SQLite stock, quotes, orders, approvals and scheduled reminders. Products and rates load on service startup. Inventory CSV seeds missing products only. Receive new stock through the dashboard. The existing observer in all-agent mode remains read-oriented and does not enforce the direct conversation stages.

Set STAGED_SALES=true, SYNC_CMS=true, AGENT_SCOPE=test, AGENT_ID, TEST_PHONE and a fresh POLL_AFTER for a separate consenting test agent. Leave LIVE_SEND=false. Install the fields in mapping.json, including the text fields journey_phase, missing_fields, contact_name, billing_type and fulfilment. Keep the existing sales_stage options. Detailed addresses, PIN and GSTIN belong to the enquiry. Messages can include customer details, so restrict access to CRM, database, logs and workflow execution history.

Configure inbound and Kipps credential IDs and the internal bridge for the isolated n8n instance. Back up workflows before using install.js --deploy. Recreate the service after changing environment or code. Bind only the restricted gateway to an authenticated HTTPS endpoint. The required function is matrix_inbound, POST /webhook/matrix-inbound with X-Kipps-Secret. Configure the staged-agent.txt prompt. Verify the platform actually supplies sender phone, inbound message ID and original timestamp. A text-only function cannot identify the buyer. If metadata is unavailable keep the integration disabled. The engine rejects a mismatched latest message.

Example synthetic payload

    {"phone":"+12025550131","event_id":"fixture-1","timestamp":"2026-12-19T05:00:00Z","text":"Quote 100 bags cement for ABC Traders pickup","details":{"business_name":"ABC Traders"}}

The provider's successful outbound reply must include the quote reference. An absent or failed receipt leaves the quote saved locally. A synchronous tool response alone does not establish delivery. Check the next poll and CMS readback. A saved refusal must be updated through verified contact permission before reminders can resume. The preview never proves a live send.

Choose one reminder owner. With n8n, disable the native timer, verify approved template mappings, configure quiet hours and test permission. Keep delivery off until the test contact, CMS, template status and callback behavior are verified. With Kipps, leave LIVE_SEND=false and use kipps-quiet.txt. Verify provider-side cancellation separately. Do not enable broad scope for the direct staged path.

For rollback, stop only the matrix-next Compose project. Back up its database before changing modes. STAGED_SALES=false selects the legacy direct handler. Use separate storage for legacy and staged sessions.

## Local n8n integration check
With the isolated Compose project running, use `node recovery/import-preview.js` on initial setup. This imports local-only credentials and replaces the three matching Matrix workflows in the preview instance. It publishes inbound and decision webhooks. Keep the scheduler inactive because the preview server already runs the timer. Wait until the import exits and /healthz/readiness returns ok.

Run `node recovery/webhook-test.js` to exercise the loopback webhook using synthetic contact +12025550139. This saves one quotation and closes the synthetic enquiry. The preview secret stays in the ignored .env. Never expose the editor or preview webhook to the internet. Production requires separate provider credentials and a verified sender.
