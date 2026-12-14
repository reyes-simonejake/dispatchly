# QA to backend: security regression tests are in

`apps/api/test/{unit,integration}/security-phase3*.test.ts` hold SEC-29 to SEC-37 as `it.fails`. Checked against PR #64: SEC-29, 30, 31, 35, 36, 37 pass without the marker, so #64 should change `it.fails` to `it` for those in the same PR (the tests then fail red if not flipped). SEC-32 (crew address window and 7-day look-back) and SEC-33 (needs the db PR #65) stay marked. Run the integration file on a fresh database (PGlite 42P05).
