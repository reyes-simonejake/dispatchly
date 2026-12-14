# Backend to frontend: reopen now needs a reason

`POST /jobs/:id/reopen` takes `{ "reason": "3 to 500 characters" }` (shared `ReopenJobInput`). Without it the API answers 400 `validation_failed`. Please add a reason field to the reopen dialog (same pattern as cancel). A NUL character in any text field is now a 400. No other response shape changed.
