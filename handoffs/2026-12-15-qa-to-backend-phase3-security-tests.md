# QA to backend: security regression tests

`apps/api/test/{unit,integration}/security-phase3*.test.ts` cover SEC-29 to SEC-37. Fixed ones (29, 30, 31, 33, 35, 36, 37) are plain tests that pass on main. SEC-32 (crew address detail only from 24 h before start to 48 h after finish; `from` at most 7 days back) is still open: two `it.fails` in the integration file turn red when it is fixed; then change them to `it`. Run the integration file on a fresh database (PGlite 42P05).
