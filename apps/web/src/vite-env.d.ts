/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the real API. Empty means same origin (the MSW mock layer). */
  readonly VITE_API_URL?: string;
  /** Set to "false" to stop the MSW mock layer from starting. */
  readonly VITE_USE_MOCKS?: string;
}
