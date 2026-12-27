import type { ComponentType } from 'react'

// Each installed component module contributes its public props and, where needed, a generic call signature.
// The loader sees the installed contract without importing any component implementation or props module.
// biome-ignore lint/suspicious/noEmptyInterface: component modules augment this interface
export interface Contract {}
// biome-ignore lint/suspicious/noEmptyInterface: generic components contribute their call signatures
export interface GenericComponents {}

/** Shared component types exposed by a style. */
export type Style = GenericComponents & {
  [Name in Exclude<keyof Contract, keyof GenericComponents>]: ComponentType<Contract[Name]>
}
