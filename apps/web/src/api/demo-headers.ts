/**
 * Demo-only request headers. The mock API uses them to act as the chosen persona
 * and to simulate screen states. The real API will use an auth token instead and
 * must ignore these headers entirely.
 */
export const PERSONA_HEADER = "x-demo-persona";
export const SCENARIO_HEADER = "x-mock-scenario";
