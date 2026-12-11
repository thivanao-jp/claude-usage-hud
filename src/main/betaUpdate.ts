import type { BetaProvidersData } from './claudeApi'

export interface BetaProviderEnabled {
  copilot: boolean
  codex: boolean
  grok: boolean
  agy: boolean
}

/**
 * Start a poll from the last published snapshot.
 * Providers that finish first must not wipe a slower one (Antigravity's weekly
 * bar) by publishing a fresh object whose in-flight fields are still null.
 * Disabled providers are cleared immediately.
 */
export function seedBetaResults(previous: BetaProvidersData, enabled: BetaProviderEnabled): BetaProvidersData {
  return {
    copilot: enabled.copilot ? previous.copilot : null,
    codex: enabled.codex ? previous.codex : null,
    grok: enabled.grok ? previous.grok : null,
    agy: enabled.agy ? previous.agy : null,
  }
}

/** Drops publishes from a poll that a newer doUpdateBeta has already replaced. */
export class BetaPublishGate {
  private generation = 0

  begin(): number {
    this.generation += 1
    return this.generation
  }

  isCurrent(generation: number): boolean {
    return generation === this.generation
  }
}
