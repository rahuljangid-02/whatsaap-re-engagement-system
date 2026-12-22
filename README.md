# WhatsApp Re-engagement System

**Start here for staged sales.** See the [isolated dashboard and deployment guide](recovery/staged.md), [stage and template configuration](recovery/sales-journey.json) and [staged agent instructions](sales/staged-agent.txt). The legacy standalone sales tool below does not enforce the staged workflow.

See the [Kipps setup guide](KIPPS_SETUP_GUIDE.md) and [30 reminder templates](KIPPS_TEMPLATES.md). Run `node recovery/templates-test.js` for simulated delivery checks. Use the ports in your local .env when they override the defaults.

## Legacy integration

[Current architecture and live blockers](recovery/submission.md) · [Isolated demo and recording script](recovery/demo-script.md). Run `node recovery/isolated.js` for synthetic evidence. Live delivery remains unverified.

Matrix co. helps wholesale building-material suppliers resume unfinished retailer enquiries through Kipps WhatsApp, Kipps Contacts and n8n. It tracks quotes, bounded price negotiation, human approval, inventory and recovered orders.

## Local preview

Use Node.js 24 and Docker Desktop with Linux containers. From this directory run

```powershell
node recovery/install.js
node sales/test.js
node recovery/test.js
node recovery/demo.js
docker compose up -d
```

The installer generates private keys in .env. Keep this file local. Open [n8n](http://localhost:5678) and the [dashboard](http://localhost:5680). The dashboard uses OPERATOR_KEY from .env. The isolated tests use sample inventory, SQLite and simulated external responses. Preview mode does not send WhatsApp messages.

## Connect the services

1. Create separate n8n Header Auth credentials for incoming X-Kipps-Secret and outgoing Kipps Authorization. Put their n8n credential IDs in INBOUND_CREDENTIAL_ID and KIPPS_CREDENTIAL_ID in .env. Optional Gemini classification uses GEMINI_CREDENTIAL_ID and USE_AI. Store API keys in n8n.
2. Run `node recovery/install.js --deploy` to import the recovery workflows and activate the scheduler. This replaces matching workflow IDs, so back up an existing instance first. With STAGED_SALES=false and SALES_HEADER_HASH empty, deployment also binds and publishes workflow 11 for standalone CSV quotations.
3. Configure the [CMS fields](recovery/mapping.json). On the WhatsApp agent, add manage_contact using [the contact instructions](sales/contact-function.txt). Use the field list and setup in the [operator guide](recovery/operations.md). The [sales prompt](sales/legacy-kipps-prompt.txt) expects process_sales_enquiry to POST product, quantity and billing to /webhook/sales. Route only that authenticated endpoint via a restricted HTTPS proxy. Never publish the editor or dashboard.
4. For Kipps-managed sending, configure [the quiet follow-up prompt](recovery/kipps-quiet.txt) on an authorized test agent. Set a two-minute delay and a maximum of two reminders. Use REMINDER_OWNER=kipps and LIVE_SEND=false to prevent duplicate n8n sends. Verify customer permission and automatic conversation mode before testing.
5. Set AGENT_ID, SYNC_CMS=true, TEST_PHONE with country code and POLL_AFTER to a fresh UTC timestamp. Set TEST_CONSENT=true only with permission. Run `docker compose up -d --force-recreate recovery`. The default scope limits processing to TEST_PHONE. The [operator guide](recovery/operations.md) covers new conversations across one agent, opt-in restock and reorder previews, verified dashboard decisions, voice notes and receipt reconciliation. The restricted gateway also forwards /webhook/sales to n8n in standalone mode.

## Architecture

- [Inbound](workflows/12_matrix_inbound.json), [scheduler](workflows/13_matrix_recovery.json) and [manager decisions](workflows/14_matrix_approval.json) call the recovery service.
- [Kipps](workflows/15_matrix_kipps.json) and [Gemini](workflows/16_matrix_ai.json) transports keep provider credentials in n8n.
- [SQLite](recovery/schema.sql) stores local journeys, deduplicated events, offers and stock. [Pricing policies](recovery/policies.json) set the discount limits. The standalone quotation workflow reads CSV independently.
- The observer matches marked native reminders and provider delivery updates. Verify unmatched sends in the Kipps inbox. Local revenue attribution requires accepted outreach and a subsequent confirmed order. See [isolated tests](recovery/results.md).

Only synthetic fixtures belong in this repository. Keep live exports, customer details, databases, generated quotes and credentials out of version control.
