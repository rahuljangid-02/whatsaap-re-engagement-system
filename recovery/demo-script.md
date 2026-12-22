# Matrix Recovery | 4 minutes 50 seconds

## Reproduce before recording

Use PowerShell with the existing Node 24 runtime. The verified version was v24.11.1. From a standalone checkout start at its root and run the last three lines.

```powershell
Set-Location -LiteralPath 'C:\Users\rahul\Kipps_Hackathon'
node --version
node recovery/isolated.js
if ($LASTEXITCODE -ne 0) { throw 'Replay failed' }
```

The runner generates ten synthetic catalog items and stock in a fresh temporary folder. It runs sales/test.js, recovery/test.js, pipeline.js, quotation-test.js and demo.js in order. SQLite is temporary or in memory. The numbered report is under the printed temporary directory at `recovery/results.md`. The other checks print to the console. The experimental SQLite warning is expected on the tested runtime. No services or setup are needed.

Expect **sales validations, 45 numbered passes, eight additional PASS lines, six numbered replay sections and exit 0**. Numbers in the suite follow execution order. Rerun the same command for fresh state. Keep the terminal output available to scroll. Show only synthetic output and [the pipeline table](submission.md). Crop local paths. Keep dashboards, secrets and live conversations off screen.

## Record

**0:00–0:30 | Show the journey table.** “A retailer asks for 100 bags of cement, then goes quiet. Can we follow up responsibly and tell whether the buyer came back? This demonstration runs our actual pricing rules, recovery engine and SQLite transactions. We simulate time, contacts, WhatsApp and provider responses.”

**0:30–1:05 | Run the command and show the quotation checks.** “The sales function takes product, quantity and optional billing. We test a preview and a written quotation using the exported calculator. Neither sales attributes nor text alone identify a sender. The synced handler rejects both. We separately verify a synthetic full event against mock history. Live identity and authentication remain unverified.”

**1:05–1:45 | Scroll to passes 1–9 and the mock CMS readback line.** “The synthetic enquiry produces a ₹35,000 quote. Stock stays at 400. We merge the contact fields, preserve existing tags and read back the quotation stage. After one simulated minute there is no reminder. At two minutes the enquiry is inactive. The test checks the retailer name, quantity and product in the mock request.”

**1:45–2:25 | Show passes 11, 20, 29, 31, 32, 35 and 38.** “A reply resets the timer. We suppress for opt-out, missing consent, expiry and quiet hours. A stored opt-in cannot override an explicit refusal in the engine. Refill enquiries need their own first template. An approved quotation mapping cannot unlock them. Pending or missing approval blocks the quote too.”

**2:25–3:05 | Show replay sections 1 and 2.** “Now we switch to a separate observation replay. One retailer lacks consent and another chat is manual. We inject two follow-ups and simulated receipt updates. The system records one read and one delivered and reaches its cap. Native quiet follow-up is currently reported off. These are fixtures.”

**3:05–3:50 | Show sections 3 and 4.** “The buyer asks for ten percent off. The policy allows five percent, giving ₹332.50 per bag. Accepting revises the quotation. Buyer confirmation in this observed conversation still requires operator verification. A wrong reference fails. A valid decision records one order and deducts 100 bags once. Repeating it fails.”

**3:50–4:20 | Show mock CMS readback and sections 5 and 6.** “The direct test links the revised quote and order in the mock CMS. We verify ORDER_CONFIRMED and RECOVERED with ₹33,250 attributed. The replay also checks opt-out, callback timing, takeover and repeat ordering. This is synthetic revenue.”

**4:20–4:50 | Show status and next test.** “The remaining proof is a consented live trace. We need current activation, authenticated identity, a verified CMS write, queue checks and explicit template approval. Then we can trace a single authorized reminder, receipt, reply and final order. No customer was contacted for this demo.”
