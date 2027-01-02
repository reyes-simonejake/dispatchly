# Demo start page and guided story

- **`/start`** (demo builds only): a first visit to `/` lands here. One button follows the story; four cards open the app as the owner, a city manager, a cleaner or a customer. Later visits go straight to the last person's home. The account menu has a way back.
- **Guide strip:** nine steps, each switching to the right person and screen, from the booking form to another city's view. It survives a reload and closes at any step. The older control tour does not open while it is showing.
- **Favicon:** `index.html` asked for one that did not exist.
- **Primary button hover:** mixing lime with ink in OKLCH turned it green; it is mixed in sRGB now.

**Checked:** typecheck, lint, 195 unit tests; new `e2e/tests/demo-start.spec.ts` (7 passed): first visit, the whole story with a real booking arriving in the inbox and absent in the other city, reload, back, close, axe in light and dark at 1440 and 360 px. Screens looked at in light, dark and phone size. A build for the real API contains none of it.

**Not in the story:** review requests (`SPEC` step 9), which are not built.
**Not tested:** Safari, Firefox, a real phone, a screen reader.
