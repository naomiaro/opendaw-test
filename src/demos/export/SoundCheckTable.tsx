import { Badge, Button, Flex, Table, Text } from "@radix-ui/themes";
import { QUIET_REFERENCE_DB, TOO_QUIET, type PassComparison, type Reading } from "@/lib/freezeBounce/soundCheck";

type RowReading = Reading | "control" | typeof TOO_QUIET;

export interface SoundCheckRow {
  readonly id: "control" | "frozen" | "bounced";
  readonly label: string;
  /** One comparison per channel, left then right */
  readonly channels: readonly PassComparison[];
  /** "control" for the live-versus-live row, else the reading against it; "too quiet to judge" under the level floor */
  readonly reading: RowReading;
  /** The same comparison over the region alone, without its tail */
  readonly regionChannels: readonly PassComparison[];
  readonly regionReading: RowReading;
  /** The reference pass's peak over both channels (dBFS) */
  readonly referencePeakDb: number;
  /** Where the region ends, in ms after the first sound */
  readonly regionEndMs: number;
  /** The peak of the difference from the first difference on (dBFS), null without a difference */
  readonly differencePeakDb: number | null;
}

const fixed = (value: number, digits: number): string => (value < 0 ? `−${(-value).toFixed(digits)}` : value.toFixed(digits));

const perChannel = (channels: readonly PassComparison[], pick: (c: Extract<PassComparison, { kind: "measured" }>) => string): string =>
  channels.map((c) => (c.kind === "measured" ? pick(c) : "—")).join(" / ");

/** Where a comparison first differs, said against the region's end, and how loud the reference still is there. */
const whereItDiffers = (row: SoundCheckRow): string | null => {
  const at = row.channels.flatMap((c) => (c.kind === "measured" && c.firstDifferenceMs !== null ? [c.firstDifferenceMs] : []));
  if (at.length === 0) return null;
  const first = Math.min(...at);
  const place = first < 50 ? "in the first frames"
    : first >= row.regionEndMs ? `in the tail, ${((first - row.regionEndMs) / 1000).toFixed(2)} s after the region ends`
      : `inside the region, ${(first / 1000).toFixed(2)} s in`;
  const level = row.differencePeakDb === null ? "" : `; the difference peaks at ${fixed(row.differencePeakDb, 1)} dBFS from there`;
  return `first differs ${(first / 1000).toFixed(2)} s after the first sound, ${place}${level}`;
};

const badge = (reading: RowReading) => (
  <Badge color={reading === "control" ? "gray" : reading === "same as live" ? "green" : reading === "differs" ? "amber" : "red"}>
    {reading === "control" ? "the floor" : reading}
  </Badge>
);

interface SoundCheckProps {
  readonly busy: boolean;
  readonly ready: boolean;
  readonly onRun: () => void;
  readonly rows: readonly SoundCheckRow[];
  readonly state: string;
}

/** The live tap's comparisons: offset after anchoring and residual against the reference pass, per channel. */
export function SoundCheckTable({ busy, ready, onRun, rows, state }: SoundCheckProps) {
  return (
    <section className="fb-panel" aria-labelledby="fb-check-head">
      <Flex justify="between" align="center" gap="3" wrap="wrap" style={{ marginBottom: 8 }}>
        <h2 className="fb-head" id="fb-check-head" style={{ margin: 0 }}>Sound check · live tap</h2>
        <Button data-testid="run-check" onClick={onRun} disabled={busy || !ready}>Run check</Button>
      </Flex>
      <p className="fb-note">
        From a fresh project, with nothing frozen or bounced and no edit of its own, the page plays the whole mix four
        times and records the engine's output: twice live (the control), once after freezing Synth A, once after
        bouncing Synth B. Each pass changed one track, so the difference between two passes belongs to that step. Each
        pass is anchored on its first sound; the offset is what is left after that, the residual is the difference
        against the reference pass in dB of its level, over the four bars alone and again with two seconds of the
        reverb's tail. A residual reads as live only within 6 dB of the control's. A comparison whose reference pass
        peaks under {QUIET_REFERENCE_DB} dBFS reads "{TOO_QUIET}": two quiet passes agree whatever they hold.
      </p>
      <div id="fb-check-state" data-check-state={state} />
      <Table.Root size="1" variant="surface">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Comparison</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Reference peak (dBFS)</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Offset (frames, L / R)</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Residual, region (dB, L / R)</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Residual, region + 2 s tail</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Reading</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.length === 0 && (
            <Table.Row>
              <Table.Cell colSpan={6}><Text size="1" color="gray">Not run yet.</Text></Table.Cell>
            </Table.Row>
          )}
          {rows.map((row) => {
            const reasons = row.channels.flatMap((c) => (c.kind === "not-measured" ? [c.reason] : []));
            const where = whereItDiffers(row);
            return (
              <Table.Row key={row.id} data-check-row={row.id} data-reading={row.reading} data-region-reading={row.regionReading}>
                <Table.Cell><Text size="2" weight="bold">{row.label}</Text></Table.Cell>
                <Table.Cell><Text size="2" className="fb-num" data-reference-peak={row.referencePeakDb.toFixed(1)}>{fixed(row.referencePeakDb, 1)}</Text></Table.Cell>
                <Table.Cell><Text size="2" className="fb-num">{perChannel(row.channels, (c) => String(c.offsetFrames))}</Text></Table.Cell>
                <Table.Cell><Text size="2" className="fb-num">{perChannel(row.regionChannels, (c) => fixed(c.residualDb, 1))}</Text></Table.Cell>
                <Table.Cell><Text size="2" className="fb-num">{perChannel(row.channels, (c) => fixed(c.residualDb, 1))}</Text></Table.Cell>
                <Table.Cell>
                  <Flex direction="column" gap="1">
                    <Text size="1">region {badge(row.regionReading)}</Text>
                    <Text size="1">with the tail {badge(row.reading)}</Text>
                    {reasons.length > 0 && <Text size="1" color="gray">{reasons.join("; ")}</Text>}
                    {where !== null && <Text size="1" color="gray">{where}</Text>}
                  </Flex>
                </Table.Cell>
              </Table.Row>
            );
          })}
        </Table.Body>
      </Table.Root>
    </section>
  );
}
