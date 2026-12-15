export const FREEZE_LABEL = "Synth A"
export const BOUNCE_LABEL = "Synth B"

/** The label the SDK gives a bounce's Tape unit: `${unitLabel} Bounce` (AudioBounce.applyEdit, studio-core AudioBounce.ts). */
export const bounceTapeLabel = (sourceLabel: string): string => `${sourceLabel} Bounce`
