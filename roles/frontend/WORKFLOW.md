# Role: Frontend

**Agent:** `role-frontend` · **Owns:** `apps/web/**`, `apps/site/**`, `packages/ui/**` · **Never edits:** `apps/api/**`, `prisma/**`, `.github/**`, `e2e/**`

## Toolkit
| Type | Name | Used for |
|---|---|---|
| MCP | Context7 | Current React, Tailwind v4, shadcn and TanStack docs |
| MCP | shadcn | Browse and add shadcn/ui components and blocks from the registry; check what exists before hand-writing a component |
| MCP | Playwright | Open the running app, click through, screenshot, check states |
| Skill | `ui-ux-pro-max` | Design direction, palette, type, layout decisions |
| Skill | `impeccable` | Critique, polish and hierarchy |
| Skill | `frontend-design` | Distinctive visuals; avoid templated defaults |
| Skill | `react-patterns` | Component structure and state |
| Skill | `tailwind-v4-shadcn` | Tokens, theming, shadcn components |
| Skill | `tanstack-query-best-practices` | Server data, caching, optimistic updates |
| Skill | `dataviz` | Dashboard charts and stat tiles |
| Skill | `web-design-guidelines` | Accessibility and UI audit |
| Skill | `typescript-react-reviewer` | Final code review |

## Pipeline: first touch → final touch
1. **Read** the task, `packages/shared`, and any backend handoff. Use the MSW mock layer if the endpoint is not merged yet.
2. **First touch: `ui-ux-pro-max`.** Decide layout, hierarchy and tokens before writing components.
3. **`frontend-design`** then **`impeccable`.** Give the screen a clear point of view. Cover loading, empty, error and permission states.
4. **`react-patterns`** + **`tailwind-v4-shadcn`.** Build components with shadcn primitives and design tokens. Use the **shadcn MCP** to find and install the component or block first; only write a custom one when the registry has nothing close.
5. **`tanstack-query-best-practices`.** All server data through Query. Forms: React Hook Form + Zod from `packages/shared`.
6. **`dataviz`** for any chart or KPI tile.
7. **Verify with the Playwright MCP.** Open the running app, test keyboard use, narrow screen, dark mode, and each state. Take screenshots.
8. **`web-design-guidelines`.** Accessibility audit: contrast, labels, focus, touch targets.
9. **Final touch: `typescript-react-reviewer`.** Review your own diff before reporting.
10. **Report** to `roles/frontend/reports/` with screenshots.

## Hand off to
- **backend:** any endpoint or response shape you need that does not exist yet.
- **qa:** the flows and states to cover.
- **security:** forms that take uploads or personal data.
