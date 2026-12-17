import { describe, expect, it, vi } from "vitest";
import type { Project } from "@opendaw/studio-core";
import type { ModulatorBox } from "@opendaw/studio-adapters";
import { modGraphIO } from "../modulationGraphIO";
import type { ModRig, ProbeKey } from "../modulationScene";
import { rigFixture, standInCopy } from "../modulationSceneFixture";
import type { TransportRender } from "../modulationTransport";
import { MENU_ROWS } from "./menu";
import { renderOfStems } from "./testSynth";
import type { ModGraphIO, ModGraphRow } from "./types";

// The package index reaches for AudioWorkletNode: the scene module gets the factories from their own file
vi.mock("@opendaw/studio-core", async () => ({
  EffectFactories: (await import("../../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js")).EffectFactories,
}));

const IDS = ["replace-keeps-targets-depths-automation", "duplicate-no-targets", "delete-removes-assignments"];

const rowOf = (id: string): ModGraphRow => {
  const row = MENU_ROWS.find((candidate) => candidate.id === id);
  if (row === undefined || row.kind !== "graph") throw new Error(`no graph row ${id}`);
  return row;
};

const moving = (frames = 48000) => Float32Array.from({ length: frames }, (_, i) => 0.5 + 0.3 * Math.sin(i / 700));

/**
 * Graph IO over stand-in copies of one live stand-in. `render` stands in for the page's: what it returns is the
 * render's reading; `patch` lets a test swap a `project.api.modulation` method on each copy for a defective one.
 */
function nodeIO(opts: { render?: (project: Project, rig: ModRig, probes: readonly ProbeKey[]) => TransportRender; patch?: (copy: Project) => void } = {}) {
  const live = rigFixture();
  const copies: ReturnType<typeof standInCopy>[] = [];
  const rendered: Project[] = [];
  const io = modGraphIO(() => {
    const copy = standInCopy(live.project);
    opts.patch?.(copy);
    copies.push(copy);
    return { copy, rig: live.rig };
  }, async (project, rig, probes) => {
    rendered.push(project);
    return (opts.render ?? ((_p, _r, keys) => renderOfStems(keys.map(() => moving()))))(project, rig, probes);
  }, 48000);
  return { live, copies, rendered, io };
}

/** Swaps one `project.api.modulation` method on a copy */
const swap = <K extends "replace" | "duplicate" | "delete">(name: K, impl: (copy: Project) => Project["api"]["modulation"][K]) =>
  (copy: Project) => { (copy.api.modulation as unknown as Record<string, unknown>)[name] = impl(copy); };

describe("MENU_ROWS", () => {
  it("lists the rows in order, as graph rows in the menu family, each quoting the manual", () => {
    expect(MENU_ROWS.map((row) => row.id)).toEqual(IDS);
    for (const row of MENU_ROWS) {
      expect(row.kind).toBe("graph");
      expect(row.family).toBe("menu");
      expect(row.expected).toBe("as-claimed");
      expect(row.claim).toMatch(/^manual §11: ".+"/);
    }
  });

  it("runs every row on copies only: the live graph keeps its modulators and boxes, every copy is terminated once", async () => {
    const { live, copies, io } = nodeIO();
    const before = { boxes: live.project.boxGraph.boxes().length, modulators: live.project.api.modulation.adapters().length };
    for (const { id } of MENU_ROWS) {
      const row = rowOf(id);
      const verdict = await row.check(io);
      expect(verdict.status, `${row.id}: ${verdict.figure}`).toBe("as-claimed");
    }
    expect(copies.length).toBe(MENU_ROWS.length);
    for (const copy of copies) expect(copy.terminated).toBe(1);
    expect(live.project.boxGraph.boxes().length).toBe(before.boxes);
    expect(live.project.api.modulation.adapters().length).toBe(before.modulators);
  });
});

describe("replace-keeps-targets-depths-automation", () => {
  const row = rowOf("replace-keeps-targets-depths-automation");

  it("renders the copy it replaced on, with A and B", async () => {
    const seen: ProbeKey[][] = [];
    const { copies, rendered, io } = nodeIO({ render: (_p, _r, probes) => { seen.push([...probes]); return renderOfStems(probes.map(() => moving())); } });
    expect((await row.check(io)).status).toBe("as-claimed");
    expect(rendered).toEqual([copies[0]]);
    expect(seen).toEqual([["A", "B"]]);
  });

  it("differs when the render after the replace holds still", async () => {
    const { io } = nodeIO({ render: (_p, _r, probes) => renderOfStems(probes.map(() => new Float32Array(48000).fill(0.5))) });
    expect((await row.check(io)).status).toBe("differs");
  });

  it("differs when Replace drops the targets (a fresh modulator of the new kind, the old one deleted)", async () => {
    const { io } = nodeIO({
      patch: swap("replace", (copy) => (modulator: ModulatorBox, kind) => {
        const label = modulator.label.getValue();
        modulator.delete();
        const fresh = kind.create(copy as never);
        fresh.label.setValue(label);
        return fresh;
      }),
    });
    expect((await row.check(io)).status).toBe("differs");
  });

  it("differs when Replace keeps the old kind's own settings (Phase carried over)", async () => {
    const { io } = nodeIO({
      patch: (copy) => {
        const original = copy.api.modulation.replace.bind(copy.api.modulation);
        swap("replace", () => (modulator: ModulatorBox, kind) => {
          const phase = (modulator as unknown as { phase: { getValue(): number } }).phase.getValue();
          const replacement = original(modulator, kind);
          (replacement as unknown as { phase: { setValue(v: number): void } }).phase.setValue(phase);
          return replacement;
        })(copy);
      },
    });
    expect((await row.check(io)).status).toBe("differs");
  });
});

describe("duplicate-no-targets", () => {
  const row = rowOf("duplicate-no-targets");

  it("differs when Duplicate makes a default modulator of the kind instead of a copy", async () => {
    const { io } = nodeIO({ patch: swap("duplicate", (copy) => (modulator: ModulatorBox) => {
      const kind = copy.api.modulation.kinds.find((candidate) => candidate.boxName === modulator.name)!;
      return kind.create(copy as never);
    }) });
    expect((await row.check(io)).status).toBe("differs");
  });

  it("differs when Duplicate carries the targets over", async () => {
    const { io } = nodeIO({
      patch: (copy) => {
        const original = copy.api.modulation.duplicate.bind(copy.api.modulation);
        swap("duplicate", () => (modulator: ModulatorBox) => {
          const twin = original(modulator);
          const [assignment] = modulator.assignments.pointerHub.incoming();
          const target = (assignment.box as unknown as { target: { targetVertex: { unwrap(): unknown } } }).target.targetVertex.unwrap();
          copy.api.modulation.assign(twin, target as never, 0.3);
          return twin;
        })(copy);
      },
    });
    expect((await row.check(io)).status).toBe("differs");
  });
});

describe("delete-removes-assignments", () => {
  const row = rowOf("delete-removes-assignments");

  it("differs when Delete leaves the assignments (they move to the other modulator)", async () => {
    const { io } = nodeIO({
      patch: swap("delete", (copy) => (modulator: ModulatorBox) => {
        const other = copy.api.modulation.adapters().map((adapter) => adapter.box).find((box) => box !== modulator)!;
        modulator.assignments.pointerHub.incoming().forEach((pointer) => pointer.refer(other.assignments));
        modulator.delete();
      }),
    });
    expect((await row.check(io)).status).toBe("differs");
  });

  it("differs when Delete removes the other modulator's assignment too", async () => {
    const { io } = nodeIO({
      patch: (copy) => {
        const original = copy.api.modulation.delete.bind(copy.api.modulation);
        swap("delete", () => (modulator: ModulatorBox) => {
          copy.api.modulation.adapters().map((adapter) => adapter.box).forEach((box) =>
            box.assignments.pointerHub.incoming().forEach((pointer) => pointer.box.delete()));
          original(modulator);
        })(copy);
      },
    });
    expect((await row.check(io)).status).toBe("differs");
  });
});

it("a graph row never receives the live project: ModGraphIO hands out copies only", () => {
  const io: ModGraphIO = nodeIO().io;
  expect(Object.keys(io).sort()).toEqual(["rate", "render", "withScene"]);
  expect(typeof io.rate).toBe("number");
});
