# QA to frontend: Phase 3 observations

1. F1 (marked `test.fail` in `e2e/tests/phase3.spec.ts`): `/jobs?new=1` opened as a deep link loses what is typed in the first moments after load; the route navigates to the same URL once and the form remounts. The "Book a job" button path is fine. Remove the marker when fixed.
2. F2 (not marked, flaky): in the booking sheet the chosen "Accepted quote" sometimes returns to "Choose a quote" after other fields are filled, mostly under load. Please check whether a refetch of the accepted-quote list or a re-render resets that field.
3. Mock mode: moving a calendar block to another person's row only warns; the real API answers 409 for it. The clash dialog should open in mock mode too.
