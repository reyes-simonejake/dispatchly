/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the real API. Empty means same origin (the MSW mock layer). */
  readonly VITE_API_URL?: string;
  /** "true" turns the MSW mock layer and demo headers on, "false" off. Unset: on in `vite dev` only. See vite.config.ts. */
  readonly VITE_USE_MOCKS?: string;
  /*
   * Public booking form, real API only. Not secrets. There is no public endpoint for these yet.
   * Cities and services are "Name=uuid" pairs separated by commas.
   */
  readonly VITE_WIDGET_KEY?: string;
  readonly VITE_WIDGET_CITIES?: string;
  readonly VITE_WIDGET_SERVICES?: string;
}

/** Resolved from VITE_USE_MOCKS in vite.config.ts; a build-time constant so unused mock code is dropped. */
declare const __USE_MOCKS__: boolean;
