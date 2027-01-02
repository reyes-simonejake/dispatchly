import { describe, expect, it } from "vitest";
import { createSeed } from "@/mocks/fixtures";
import { STORY } from "./demo-story";
import { canAccess, NAV } from "./nav";

describe("the demo story", () => {
  const { personas } = createSeed();

  it("only asks a person to open a screen their role may use", () => {
    for (const step of STORY) {
      if (step.personaId === null) continue;
      const persona = personas.find((p) => p.id === step.personaId);
      const item = NAV.find((n) => step.path === n.path || step.path.startsWith(`${n.path}/`));
      expect(persona, step.title).toBeDefined();
      expect(item && canAccess(persona!.role, item.id), step.title).toBe(true);
    }
  });
});
