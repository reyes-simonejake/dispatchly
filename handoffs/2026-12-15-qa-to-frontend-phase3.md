# QA to frontend: Phase 3 observations

1. F1: the booking sheet (`/jobs`, "Book a job") is cleared by a re-navigation to the same URL shortly after the app loads. With the deep link `/jobs?new=1`, text typed right after load is gone within a second; under load the button path loses quote, service and address together. Please find what navigates (session or MSW start-up) and keep the sheet mounted.
2. F3: "I\u2019m finished" opens on the optimistic tick, before the last tick is saved; a quick tap gets "tick the steps left". Disable it until the tick is saved, or retry the finish once after the pending tick settles.
3. Mock mode: moving a calendar block to another person's row only warns; the real API answers 409 for it. The clash dialog should open in mock mode too.
