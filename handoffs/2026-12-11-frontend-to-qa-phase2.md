# frontend → qa

**Task:** e2e coverage for the Phase 2 screens (SPEC demo steps 1 to 3). All run against the demo mock.
**Flows:**
1. `/book` with `?utm_source=google&utm_medium=cpc&utm_campaign=...&gclid=...`: send, see "Thanks, we have your request". With `/leads` open in a second tab of the same context, the inquiry appears within about 10 s.
2. Open it: routing explanation, countdown, source with the ad click id. "Practice: skip to the end of the reply time" passes it to the next person and logs "Passed on: no reply in time".
3. "Give to <name>" and "Choose someone else"; "Mark as replied" shows "First contact made in ...".
4. "Open customer record": timeline, "Where they came from".
5. Merge: customer `cus-dup-1` shows "Review and merge"; confirm the checkbox, "Merge records".
6. States: practice views empty / can't connect / slow internet on `/leads` and `/customers`; `usr-theo` opening another city's lead id shows "You can’t open this inquiry"; `/book` returns 429 on the sixth send within a minute.
**Not covered by e2e today:** real-API mode (sign-in, refresh, sign-out). It was checked by hand against a throwaway stub only. A run against the real API is still needed.
**Note:** the mock database key is now `dispatchly.mock-db.v5-crm`. The 132 existing tests pass unchanged.
