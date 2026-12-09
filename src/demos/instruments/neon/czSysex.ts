// The Casio CZ-101/1000 single-tone SysEx dump, read and written for the Neon demo. The SDK keeps its codec inside
// Neon's plugin editor and no longer exports it (crates/stock-devices/device-neon/editor/CzSysex.ts in openDAW); this
// is the repo's own implementation of the same published dump format, held to the same bytes by the golden fixture
// in neonPresets.test.ts. Values stay in the hardware's raw domains (0-99 and so on), which is what Neon's fields store,
// except detune (note and fine here), which `applyCzTone` converts to cents.

/** One envelope: eight rate/level stages, a 1-based sustain stage (0 for none) and a 1-based end stage. */
export interface CzEnvelope {
  readonly rates: ReadonlyArray<number>;
  readonly levels: ReadonlyArray<number>;
  readonly sustain: number;
  readonly end: number;
}

export interface CzLine {
  /** Panel wave 0-7 (Saw, Square, Pulse, Double Sine, Saw-Pulse, Res. Saw, Res. Triangle, Res. Trapezoid) */
  readonly wave1: number;
  /** 0 = off, otherwise the panel wave + 1 */
  readonly wave2: number;
  readonly dcwKeyFollow: number;
  readonly dcaKeyFollow: number;
  readonly pitchEnv: CzEnvelope;
  readonly dcwEnv: CzEnvelope;
  readonly dcaEnv: CzEnvelope;
}

export interface CzTone {
  /** 0-3: 1, 2, 1+1', 1+2' */
  readonly lineSelect: number;
  /** 0 off, 1 ring, 2 noise */
  readonly modulation: number;
  /** -1, 0 or +1 */
  readonly octave: number;
  /** Signed semitones */
  readonly detuneNote: number;
  /** Signed fine steps, 60 to a semitone */
  readonly detuneFine: number;
  /** 0 Triangle, 1 Saw Up, 2 Saw Down, 3 Square */
  readonly vibratoWave: number;
  readonly vibratoDelay: number;
  readonly vibratoRate: number;
  readonly vibratoDepth: number;
  readonly lines: readonly [CzLine, CzLine];
}

// ---- Layout of the 128-byte tone block (offsets into the de-nibbled data) ----

const TONE_LENGTH = 128;
const HEADER_LENGTH = 7; // F0 44 00 00 7n 20 pp
const DUMP_LENGTH = HEADER_LENGTH + TONE_LENGTH * 2 + 1;

const AT = {
  octaveAndLines: 0, detuneSign: 1, detuneFine: 2, detuneNote: 3,
  vibratoWave: 4, vibratoDelay: 5, vibratoRate: 8, vibratoDepth: 11,
} as const;

/** Where each line keeps its two wave bytes and its parameter block. Only line 1 carries the modulation bits. */
const LINE_AT = [
  { waves: 14, block: 16 },
  { waves: 71, block: 73 },
] as const;

/** Offsets inside a line's block: two key-follow pairs, then three envelopes of one end byte and eight byte pairs. */
const BLOCK_AT = { dcaKeyFollow: 0, dcwKeyFollow: 2, dca: 4, dcw: 21, pitch: 38 } as const;

// ---- Waves ----

/** The 3-bit wave code of each panel wave; the three resonance waves share one code and differ by window. */
const WAVE_CODE = [0b000, 0b001, 0b010, 0b100, 0b101, 0b110, 0b110, 0b110];
const RESONANCE_CODE = 0b110;
const FIRST_RESONANCE_WAVE = 5;
/** The window each panel wave needs (only the resonance waves have one). */
const WAVE_WINDOW = [0, 0, 0, 0, 0, 1, 2, 3];

function panelWaveOf(code: number, window: number): number {
  if (code === RESONANCE_CODE) return FIRST_RESONANCE_WAVE - 1 + clamp(window, 1, 3);
  return Math.max(0, WAVE_CODE.indexOf(code));
}

const MODULATION_CODE = [0b000, 0b100, 0b011]; // off, ring, noise

// ---- Single values ----

const VIBRATO_WAVE_BYTE = [0x08, 0x04, 0x20, 0x02];

/** The second byte of each key-follow pair, indexed by key follow 0-9. */
const DCA_KEY_FOLLOW_TAIL = [0x00, 0x08, 0x11, 0x1a, 0x24, 0x2f, 0x3a, 0x45, 0x52, 0x5f];
const DCW_KEY_FOLLOW_TAIL = [0x00, 0x1f, 0x2c, 0x39, 0x46, 0x53, 0x60, 0x6e, 0x92, 0xff];

/** A byte codec between a 0-99 panel value and its 7-bit stored form. */
interface ByteScale {
  readonly toByte: (value: number) => number;
  readonly fromByte: (byte: number) => number;
}

/**
 * 0-99 spread over 0..`span` and stored `offset` higher; 99 is stored as `full` and any byte from `full` up reads 99.
 * Only the DCW rate has an offset (8), and its full byte (0x77) sits below offset + span.
 */
function linearScale(span: number, offset = 0, full = offset + span): ByteScale {
  return {
    toByte: value => (value <= 0 ? offset : value >= 99 ? full : offset + Math.floor((span * value) / 99)),
    fromByte: byte => {
      const masked = byte & 0x7f;
      if (masked <= offset) return 0;
      if (masked >= full) return 99;
      return Math.min(99, Math.floor((99 * (masked - offset)) / span) + 1);
    },
  };
}

const DCA_RATE = linearScale(119);
const DCW_RATE = linearScale(119, 8, 0x77);
const PITCH_RATE = linearScale(127);
const LEVEL = linearScale(127);
/** Pitch levels are stored as they are up to 63 and four higher above it. */
const PITCH_LEVEL: ByteScale = {
  toByte: value => (value <= 0x3f ? value : value + 4),
  fromByte: byte => {
    const stored = byte & 0x7f;
    return stored <= 0x3f ? stored : Math.min(99, stored - 4);
  },
};

const ENVELOPES = [
  { key: "dcaEnv", at: BLOCK_AT.dca, rate: DCA_RATE, level: LEVEL },
  { key: "dcwEnv", at: BLOCK_AT.dcw, rate: DCW_RATE, level: LEVEL },
  { key: "pitchEnv", at: BLOCK_AT.pitch, rate: PITCH_RATE, level: PITCH_LEVEL },
] as const;

// The vibrato values are stored as triples: the value, then a 16-bit figure. Below a threshold the figure follows a
// simple rule; above it the hardware uses the tables below (delay from 32, rate from 25, depth from 32).
const VIBRATO_DELAY_FROM_32 = [
  0x0021, 0x0023, 0x0025, 0x0027, 0x0029, 0x002b, 0x002d, 0x002f, 0x0031, 0x0033, 0x0035, 0x0037,
  0x0039, 0x003b, 0x003d, 0x003f, 0x0043, 0x0047, 0x004b, 0x004f, 0x0053, 0x0057, 0x005b, 0x005f,
  0x0063, 0x0067, 0x006b, 0x006f, 0x0073, 0x0077, 0x007b, 0x007f, 0x0087, 0x008f, 0x0097, 0x009f,
  0x00a7, 0x00af, 0x00b7, 0x00bf, 0x00c7, 0x00cf, 0x00d7, 0x00df, 0x00e7, 0x00ef, 0x00f7, 0x00ff,
  0x010f, 0x011f, 0x012f, 0x013f, 0x014f, 0x015f, 0x016f, 0x017f, 0x018f, 0x019f, 0x01af, 0x01bf,
  0x01cf, 0x01df, 0x01ef, 0x01ff, 0x021f, 0x023f, 0x025f, 0x027f,
];
const VIBRATO_RATE_FROM_25 = [
  0x0340, 0x0360, 0x0380, 0x03a0, 0x03c0, 0x03e0, 0x0400, 0x0460, 0x04a0, 0x04e0, 0x0520, 0x0560,
  0x05a0, 0x05e0, 0x0620, 0x0660, 0x06a0, 0x06e0, 0x0720, 0x0760, 0x07a0, 0x07e0, 0x0820, 0x08e0,
  0x0960, 0x09e0, 0x0a60, 0x0ae0, 0x0b60, 0x0be0, 0x0c60, 0x0ce0, 0x0d60, 0x0de0, 0x0e60, 0x0ee0,
  0x0f60, 0x0fe0, 0x1060, 0x11e0, 0x12e0, 0x13e0, 0x14e0, 0x15e0, 0x16e0, 0x17e0, 0x18e0, 0x19e0,
  0x1ae0, 0x1be0, 0x1ce0, 0x1de0, 0x1ee0, 0x1fe0, 0x20e0, 0x23e0, 0x25e0, 0x27e0, 0x29e0, 0x2be0,
  0x2de0, 0x2fe0, 0x31e0, 0x33e0, 0x35e0, 0x37e0, 0x39e0, 0x3be0, 0x3de0, 0x3fe0, 0x41e0, 0x47e0,
  0x4be0, 0x4fe0, 0x53e0,
];
const VIBRATO_DEPTH_FROM_32 = [
  0x0023, 0x0025, 0x0027, 0x0029, 0x002b, 0x002d, 0x002f, 0x0031, 0x0033, 0x0035, 0x0037, 0x0039,
  0x003b, 0x003d, 0x003f, 0x0041, 0x0047, 0x004b, 0x004f, 0x0053, 0x0057, 0x005b, 0x005f, 0x0063,
  0x0067, 0x006b, 0x006f, 0x0073, 0x0077, 0x007b, 0x007f, 0x0083, 0x008f, 0x0097, 0x009f, 0x00a7,
  0x00af, 0x00b7, 0x00bf, 0x00c7, 0x00cf, 0x00d7, 0x00df, 0x00e7, 0x00ef, 0x00f7, 0x00ff, 0x0107,
  0x011f, 0x012f, 0x013f, 0x014f, 0x015f, 0x016f, 0x017f, 0x018f, 0x019f, 0x01af, 0x01bf, 0x01cf,
  0x01df, 0x01ef, 0x01ff, 0x020f, 0x023f, 0x025f, 0x027f, 0x0300,
];

function vibratoFigure(kind: "delay" | "rate" | "depth", value: number): number {
  switch (kind) {
    case "rate": return value < 25 ? (value + 1) * 0x20 : VIBRATO_RATE_FROM_25[value - 25];
    case "delay": return value < 32 ? value : VIBRATO_DELAY_FROM_32[value - 32];
    case "depth": return value < 32 ? value + 1 : VIBRATO_DEPTH_FROM_32[value - 32];
  }
}

function writeVibrato(data: Uint8Array, at: number, kind: "delay" | "rate" | "depth", value: number): void {
  const figure = vibratoFigure(kind, value);
  data[at] = value;
  data[at + 1] = (figure >> 8) & 0xff;
  data[at + 2] = figure & 0xff;
}

// ---- Fine detune ----
// Fine steps 0..15 are stored as they are; above that each group of fifteen steps takes the next high nibble, with the
// low nibble counting 1..15 inside the group.

function fineToByte(fine: number): number {
  if (fine <= 15) return fine;
  const group = Math.floor((fine - 16) / 15) + 1;
  return (group << 4) | (((fine - 16) % 15) + 1);
}

const fineFromByte = (byte: number): number => ((byte >> 4) & 0x0f) * 15 + (byte & 0x0f);

// ---- Envelopes ----

function writeEnvelope(data: Uint8Array, at: number, envelope: CzEnvelope, rate: ByteScale, level: ByteScale): void {
  data[at] = clamp(envelope.end, 1, 8) - 1;
  let previousLevel = 0;
  for (let stage = 0; stage < 8; stage++) {
    const target = envelope.levels[stage] ?? 0;
    const falling = target < previousLevel ? 0x80 : 0;
    const sustains = envelope.sustain === stage + 1 ? 0x80 : 0;
    data[at + 1 + stage * 2] = rate.toByte(envelope.rates[stage] ?? 0) | falling;
    data[at + 2 + stage * 2] = level.toByte(target) | sustains;
    previousLevel = target;
  }
}

function readEnvelope(data: Uint8Array, at: number, rate: ByteScale, level: ByteScale): CzEnvelope {
  const rates: number[] = [];
  const levels: number[] = [];
  let sustain = 0;
  for (let stage = 0; stage < 8; stage++) {
    const levelByte = data[at + 2 + stage * 2];
    rates.push(rate.fromByte(data[at + 1 + stage * 2]));
    levels.push(level.fromByte(levelByte));
    if (sustain === 0 && (levelByte & 0x80) !== 0) sustain = stage + 1;
  }
  return { rates, levels, sustain, end: (data[at] & 0x07) + 1 };
}

// ---- Lines ----

function writeLine(data: Uint8Array, index: 0 | 1, line: CzLine, modulation: number): void {
  const { waves, block } = LINE_AT[index];
  const secondOn = line.wave2 > 0;
  const second = secondOn ? line.wave2 - 1 : 0;
  // One window serves both waves: the first wave's if it is a resonance wave, else the second's.
  const window = WAVE_WINDOW[line.wave1] || (secondOn ? WAVE_WINDOW[second] : 0);
  data[waves] = (WAVE_CODE[line.wave1] << 5) | (WAVE_CODE[second] << 2) | (secondOn ? 0b10 : 0);
  data[waves + 1] = ((MODULATION_CODE[modulation] ?? 0) << 3) | window;
  data[block + BLOCK_AT.dcaKeyFollow] = line.dcaKeyFollow;
  data[block + BLOCK_AT.dcaKeyFollow + 1] = DCA_KEY_FOLLOW_TAIL[line.dcaKeyFollow] ?? 0;
  data[block + BLOCK_AT.dcwKeyFollow] = line.dcwKeyFollow;
  data[block + BLOCK_AT.dcwKeyFollow + 1] = DCW_KEY_FOLLOW_TAIL[line.dcwKeyFollow] ?? 0;
  for (const { key, at, rate, level } of ENVELOPES) writeEnvelope(data, block + at, line[key], rate, level);
}

function readLine(data: Uint8Array, index: 0 | 1): { line: CzLine; modulation: number } {
  const { waves, block } = LINE_AT[index];
  const first = data[waves];
  const second = data[waves + 1];
  const window = second & 0x07;
  const modulationIndex = index === 0 ? MODULATION_CODE.indexOf((second >> 3) & 0x07) : 0;
  const [dcaEnv, dcwEnv, pitchEnv] = ENVELOPES.map(({ at, rate, level }) => readEnvelope(data, block + at, rate, level));
  return {
    line: {
      wave1: panelWaveOf((first >> 5) & 0x07, window),
      wave2: (first & 0b10) !== 0 ? panelWaveOf((first >> 2) & 0x07, window) + 1 : 0,
      dcwKeyFollow: Math.min(data[block + BLOCK_AT.dcwKeyFollow] & 0x0f, 9),
      dcaKeyFollow: Math.min(data[block + BLOCK_AT.dcaKeyFollow] & 0x0f, 9),
      pitchEnv, dcwEnv, dcaEnv,
    },
    modulation: Math.max(0, modulationIndex),
  };
}

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);

export namespace CzSysex {
  /** True for bytes framed as a Casio tone dump (F0 44 … F7, long enough for a tone). The payload is not checked. */
  export function isToneDump(bytes: Uint8Array): boolean {
    return bytes.length >= TONE_LENGTH * 2 + 2 && bytes[0] === 0xf0 && bytes[1] === 0x44 && bytes[bytes.length - 1] === 0xf7;
  }

  /** Read a tone from a dump. Total on any framed payload: junk decodes to some tone, it does not throw. */
  export function decode(bytes: Uint8Array): CzTone {
    if (!isToneDump(bytes)) throw new Error("Not a Casio CZ tone dump");
    // The tone is the last 256 bytes before F7, as low-first nibbles, whatever the header's length.
    const start = bytes.length - 1 - TONE_LENGTH * 2;
    const data = Uint8Array.from({ length: TONE_LENGTH }, (_, i) =>
      ((bytes[start + i * 2 + 1] & 0x0f) << 4) | (bytes[start + i * 2] & 0x0f));
    const octaveCode = (data[AT.octaveAndLines] >> 2) & 0x03;
    const sign = (data[AT.detuneSign] & 0x01) !== 0 ? -1 : 1;
    const one = readLine(data, 0);
    const two = readLine(data, 1);
    return {
      lineSelect: data[AT.octaveAndLines] & 0x03,
      modulation: one.modulation,
      octave: octaveCode === 1 ? 1 : octaveCode === 2 ? -1 : 0,
      detuneNote: sign * Math.min(data[AT.detuneNote] & 0x3f, 47),
      detuneFine: sign * Math.min(fineFromByte(data[AT.detuneFine]), 60),
      vibratoWave: Math.max(0, VIBRATO_WAVE_BYTE.indexOf(data[AT.vibratoWave])),
      vibratoDelay: Math.min(data[AT.vibratoDelay], 99),
      vibratoRate: Math.min(data[AT.vibratoRate], 99),
      vibratoDepth: Math.min(data[AT.vibratoDepth], 99),
      lines: [one.line, two.line],
    };
  }

  /** Write a tone as a single-tone dump on MIDI `channel` (0-15) for `program`. */
  export function encode(tone: CzTone, channel = 0, program = 0x60): Uint8Array {
    const data = new Uint8Array(TONE_LENGTH);
    const octaveCode = tone.octave > 0 ? 1 : tone.octave < 0 ? 2 : 0;
    data[AT.octaveAndLines] = (octaveCode << 2) | (tone.lineSelect & 0x03);
    data[AT.detuneSign] = tone.detuneNote < 0 || tone.detuneFine < 0 ? 0x01 : 0x00;
    data[AT.detuneFine] = fineToByte(Math.min(Math.abs(tone.detuneFine), 60));
    data[AT.detuneNote] = Math.min(Math.abs(tone.detuneNote), 47);
    data[AT.vibratoWave] = VIBRATO_WAVE_BYTE[tone.vibratoWave] ?? VIBRATO_WAVE_BYTE[0];
    writeVibrato(data, AT.vibratoDelay, "delay", tone.vibratoDelay);
    writeVibrato(data, AT.vibratoRate, "rate", tone.vibratoRate);
    writeVibrato(data, AT.vibratoDepth, "depth", tone.vibratoDepth);
    writeLine(data, 0, tone.lines[0], tone.modulation);
    writeLine(data, 1, tone.lines[1], 0);

    const bytes = new Uint8Array(DUMP_LENGTH);
    bytes.set([0xf0, 0x44, 0x00, 0x00, 0x70 | (channel & 0x0f), 0x20, program]);
    data.forEach((byte, i) => {
      bytes[HEADER_LENGTH + i * 2] = byte & 0x0f;
      bytes[HEADER_LENGTH + i * 2 + 1] = (byte >> 4) & 0x0f;
    });
    bytes[DUMP_LENGTH - 1] = 0xf7;
    return bytes;
  }
}
