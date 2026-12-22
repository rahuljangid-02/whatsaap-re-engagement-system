# Isolated test run

Real SQLite, CSV and sales engine. In-memory Kipps and Gemini doubles. No WhatsApp traffic.

1. PASS — Create contact
2. PASS — Existing contact
3. PASS — CMS field and tag merge
4. PASS — Activity sync
5. PASS — Product
6. PASS — Stock check
7. PASS — Quote
8. PASS — Inactivity
9. PASS — First reminder
10. PASS — Distinct second and cap
11. PASS — Inbound cancels due time
12. PASS — Price objection
13. PASS — 4% authorized
14. PASS — 10% counter
15. PASS — Escalation and price floor
16. PASS — Confirmation
17. PASS — Duplicate order
18. PASS — Single deduction
19. PASS — Rejection
20. PASS — Opt out
21. PASS — Gemini cooldown
22. PASS — CMS retry and ambiguous send suppression
23. PASS — Webhook replay
24. PASS — SQLite reopen
25. PASS — Recovery attribution
26. PASS — Local recovery with mocked APIs
27. PASS — Competing orders and direct sale
28. PASS — Hindi, Hinglish, pause and dry-run deduplication
29. PASS — No consent
30. PASS — Requested callback time
31. PASS — Expired quote suppressed
32. PASS — Quiet hours in India
33. PASS — Invalid AI decision
34. PASS — Idempotent restock preview
35. PASS — Opt-in replenishment opens separate enquiry
36. PASS — Open quote recovers missing timer without duplicate or premature reminder
37. PASS — Stage recovery respects explicit pause and rejection
38. PASS — Kipps owns reminders even if the n8n send flag is accidentally enabled
39. PASS — Prefer business name, then saved contact name with city
40. PASS — Partial profiles and placeholder values
41. PASS — Refresh profile during the same enquiry without copying personal name into business name
42. PASS — Background sync preserves a newer CMS correction
43. PASS — Pending, closed, opted-out, manual, approval and capped conversations
44. PASS — All agent conversations across pages, including non-test numbers
45. PASS — Preview does not block the live reminder
