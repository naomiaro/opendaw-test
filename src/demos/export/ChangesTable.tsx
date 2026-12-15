import { Button, Flex, Table, Text } from "@radix-ui/themes";
import type { ChangeId } from "@/lib/freezeBounce/readers";

export interface ChangeRow {
  readonly id: number;
  readonly change: ChangeId;
  readonly freeze: string;
  readonly bounce: string;
  /** The state words read after the change, e.g. "Synth A: frozen" */
  readonly freezeNow: string;
  readonly bounceNow: string;
  /** Engine CPU over a few seconds of playback after the change, as `cpuLine` shows it */
  readonly cpu: string | null;
  /** Why a row has no CPU figure (the reopened project runs no engine); null when `cpu` is the reading */
  readonly cpuNote: string | null;
  /** A live-tap comparison made for this row (Move a note), one line; null when none was made */
  readonly sound: string | null;
}

export const CHANGES: readonly { id: ChangeId; label: string }[] = [
  { id: "tempo", label: "Tempo 112 → 128" },
  { id: "move-note", label: "Move a note" },
  { id: "undo", label: "Undo" },
  { id: "delete-source", label: "Delete the source" },
  { id: "save-reopen", label: "Save and reopen" },
];

export const changeLabel = (id: ChangeId): string => CHANGES.find((change) => change.id === id)?.label ?? id;

interface ChangesTableProps {
  readonly busy: boolean;
  readonly ready: boolean;
  readonly onChange: (id: ChangeId) => void;
  readonly rows: readonly ChangeRow[];
}

/** The change buttons and what each side did, newest first. */
export function ChangesTable({ busy, ready, onChange, rows }: ChangesTableProps) {
  return (
    <section className="fb-panel" aria-labelledby="fb-changes-head">
      <h2 className="fb-head" id="fb-changes-head">Try a change: it hits both sides</h2>
      <p className="fb-note">
        Each button first rebuilds the same starting point, Synth A frozen and Synth B bounced (a fresh project, a freeze
        render, a bounce render and a few seconds of playback per step for the CPU figures), then applies the change to
        both tracks. The table shows what the SDK reports afterwards. Save and reopen saves the project to bytes and
        loads them into a second project, then reads that one. Move a note also records the mix before and after the
        move and once more after Unfreeze, to hear whether the frozen audio follows the edit.
      </p>
      <Flex gap="2" wrap="wrap" style={{ marginBottom: 14 }}>
        {CHANGES.map((change) => (
          <Button key={change.id} variant="soft" data-change={change.id} disabled={busy || !ready}
            onClick={() => onChange(change.id)}>
            {change.label}
          </Button>
        ))}
      </Flex>
      <Table.Root size="1" variant="surface">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Change</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Freeze side</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Bounce side</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Engine CPU after</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.length === 0 && (
            <Table.Row>
              <Table.Cell colSpan={4}><Text size="1" color="gray">No change yet.</Text></Table.Cell>
            </Table.Row>
          )}
          {rows.map((row) => (
            <Table.Row key={row.id} data-change-row={row.change} data-freeze={row.freeze} data-bounce={row.bounce}>
              <Table.Cell><Text size="2" weight="bold">{changeLabel(row.change)}</Text></Table.Cell>
              <Table.Cell>
                <Flex direction="column" gap="1">
                  <Text size="2">{row.freeze}</Text>
                  {row.freezeNow !== "" && <Text size="1" color="gray">{row.freezeNow}</Text>}
                  {row.sound !== null && <Text size="1" data-sound={row.sound}>{row.sound}</Text>}
                </Flex>
              </Table.Cell>
              <Table.Cell>
                <Flex direction="column" gap="1">
                  <Text size="2">{row.bounce}</Text>
                  {row.bounceNow !== "" && <Text size="1" color="gray">{row.bounceNow}</Text>}
                </Flex>
              </Table.Cell>
              <Table.Cell>
                <Text size="1" className="fb-num">{row.cpuNote ?? row.cpu ?? "no reading"}</Text>
              </Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
    </section>
  );
}
