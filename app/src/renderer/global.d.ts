import type { AiStroBridge } from '../shared/bridge';

declare global {
  interface Window {
    readonly aiStro: AiStroBridge;
  }
}

export {};
