import type { PcApi } from '../src/main/preload';

declare global {
  interface Window {
    /** API del proceso principal expuesta por preload.ts. */
    pc: PcApi;
  }
}

export {};
