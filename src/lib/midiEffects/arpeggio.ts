import { intRangeOf, parameterLabelsOf } from "@/lib/deviceSchemas";

// The Arpeggio's walks, orders, rates and seed range as its schema states them (the device's plugin carries them
// as parameter labels and constraints). Functions, not constants: the schema exists once the catalogue is installed.

const BOX_TYPE = "ArpeggioDeviceBox";

/** The walks in `modeIndex` order: "Up", "Down", …, "Walk". */
export const arpeggioModes = (): readonly string[] => parameterLabelsOf(BOX_TYPE, "modeIndex");

/** The note orders in `order` order: "Played", "Pitch". */
export const arpeggioOrders = (): readonly string[] => parameterLabelsOf(BOX_TYPE, "order");

/** The rates in `rateIndex` order as [numerator, denominator] of a whole note, parsed from the labels ("3/16"). */
export const arpeggioRateFractions = (): ReadonlyArray<readonly [number, number]> =>
  parameterLabelsOf(BOX_TYPE, "rateIndex").map((label) => {
    const match = /^(\d+)\/(\d+)$/.exec(label);
    if (match === null) throw new Error(`Arpeggio rate label '${label}' is not a fraction`);
    return [Number(match[1]), Number(match[2])] as const;
  });

/** The largest seed the device takes. */
export const arpeggioMaxSeed = (): number => intRangeOf(BOX_TYPE, "seed").max;
