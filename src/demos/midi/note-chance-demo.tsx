/**
 * Note Chance demo, "same loop, two worlds": one drums-plus-bass loop, 4 bars at 100 bpm, in a region 32 passes long
 * looping its one-pass collection. Written plays every note; Varied lets the four moves (chance, ratchets, a Play All
 * fill group, a Play One group) and the seed decide on each pass. Nothing jumps back while playing (a jump back rolls
 * chance anew, and the grid reads a render without one): the end of the region, and a history jump while playing,
 * restart the transport instead (`RestartController`). Changes land on the next pass boundary. What the grid draws is read from an
 * offline render of the next passes, one stem per instrument, never predicted.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AnimationFrame } from "@opendaw/lib-dom";
import type { Terminable } from "@opendaw/lib-std";
import type { Project } from "@opendaw/studio-core";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { loadAudioFile } from "@/lib/audioUtils";
import { waitForLoadingComplete } from "@/lib/engineLoading";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { CONSOLE_STYLES, CODE_BLOCK_STYLE } from "@/lib/design/consoleTheme";
import { BPM, PASS_PPQN, PASSES, REGION_START_PPQN, RENDER_WINDOW_PASSES } from "@/lib/noteChance/pattern";
import { MOVES, applyMoves, slotsFor, writeWritten, type Collections, type MoveId } from "@/lib/noteChance/moves";
import { buildNoteChanceProject } from "@/lib/noteChance/project";
import {
  PassHistory as PassHistoryLog, PassQueue, effectiveMoves, sameWorld, type PassRecord, type WorldState,
} from "@/lib/noteChance/passQueue";
import { RenderAhead, renderPassesFn } from "@/lib/noteChance/renderPasses";
import { RestartController } from "@/lib/noteChance/restart";
import { RenderErrorState, RenderWindow, settlePending, shownRead } from "@/lib/noteChance/pageHelpers";
import type { PassRead } from "@/lib/noteChance/readPasses";
import type { SchedulerStatus } from "@/lib/midiEffects/renderScheduler";
import { NOTE_CHANCE_STYLES, NoteChanceGrid, NoteChanceLegend } from "./NoteChanceGrid";
import { HISTORY_STYLES, PassHistory } from "./PassHistory";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Code, Container, Flex, SegmentedControl, Text, TextField, Theme } from "@radix-ui/themes";
import { PlayIcon, StopIcon, UpdateIcon } from "@radix-ui/react-icons";

const SAMPLES = {
  kick: "/audio/90sSamplePack/Kick/Kick 2.wav",
  snare: "/audio/90sSamplePack/Snare/Snare 5.wav",
  hat: "/audio/90sSamplePack/Hats/Hi Hat 27.wav",
} as const;
const INITIAL_SEED = 4711;
const ALL_MOVES: ReadonlySet<MoveId> = new Set(MOVES.map((move) => move.id));
const INITIAL_WORLD: WorldState = { varied: false, moves: ALL_MOVES, seed: INITIAL_SEED };
/** Ask for the next window this many passes before the rendered one runs out */
const EXTEND_BEFORE_PASSES = 2;
const SEED_MAX = 99_999;

const PAGE_STYLES = `
.nc-panel { border: 1px solid var(--mc-line); border-radius: 4px; background: var(--mc-panel); padding: 18px 20px; }
.nc-head { font-family: var(--mc-mono); font-size: 11px; font-weight: 600; letter-spacing: 0.18em;
  text-transform: uppercase; color: var(--mc-label); margin: 0 0 12px; }
.nc-counter { font-family: var(--mc-mono); font-size: 13px; color: var(--mc-text); font-variant-numeric: tabular-nums; }
.nc-moves { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1px; background: var(--mc-line);
  border: 1px solid var(--mc-line); border-radius: 4px; overflow: hidden; margin-bottom: 20px; }
@media (max-width: 880px) { .nc-moves { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 520px) { .nc-moves { grid-template-columns: 1fr; } }
.nc-move { all: unset; box-sizing: border-box; display: flex; flex-direction: column; gap: 6px; padding: 12px 14px;
  background: var(--mc-panel); cursor: pointer; transition: background 120ms ease; }
.nc-move:hover { background: var(--mc-panel-hover); }
.nc-move:focus-visible { outline: 2px solid var(--mc-amber); outline-offset: -2px; }
.nc-move[aria-disabled="true"] { cursor: default; opacity: 0.55; }
.nc-move-name { font-family: var(--mc-mono); font-size: 13px; font-weight: 600; color: var(--mc-muted);
  display: flex; align-items: center; gap: 8px; }
.nc-move-name::before { content: ""; width: 9px; height: 9px; border-radius: 50%; border: 1px solid var(--mc-muted); }
.nc-move[aria-pressed="true"] .nc-move-name { color: var(--mc-text); }
.nc-move[aria-pressed="true"] .nc-move-name::before { background: var(--mc-amber); border-color: var(--mc-amber); }
.nc-move-writes { font-family: var(--mc-mono); font-size: 11px; line-height: 1.5; color: var(--mc-label); }
@media (prefers-reduced-motion: reduce) { .nc-move { transition: none; } }
`;

interface Built {
  project: Project;
  collections: Collections;
  renderAhead: RenderAhead;
}

const REGION_END_PPQN = REGION_START_PPQN + PASSES * PASS_PPQN;

const passAt = (position: number): number =>
  Math.min(PASSES - 1, Math.max(0, Math.floor((position - REGION_START_PPQN) / PASS_PPQN)));

const randomSeed = (): number => 1 + Math.floor(Math.random() * SEED_MAX);

const differs = (pending: WorldState | null, applied: WorldState, pick: (state: WorldState) => unknown): boolean =>
  pending !== null && pick(pending) !== pick(applied);

function NoteChanceDemo() {
  const [built, setBuilt] = useState<Built | null>(null);
  const [status, setStatus] = useState("Starting engine…");
  const [initError, setInitError] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [frameError, setFrameError] = useState<string | null>(null);
  const [restartError, setRestartError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [applied, setApplied] = useState<WorldState>(INITIAL_WORLD);
  const [pending, setPending] = useState<WorldState | null>(null);
  const [pass, setPass] = useState(0);
  const [renderStatus, setRenderStatus] = useState<SchedulerStatus>("idle");
  const [readsVersion, setReadsVersion] = useState(0);
  const [records, setRecords] = useState<ReadonlyArray<PassRecord>>([]);
  const [seedText, setSeedText] = useState(String(INITIAL_SEED));
  /** The pass a history strip jumped to, with the read the strip carried */
  const [jumped, setJumped] = useState<{ pass: number; slots: PassRead | null } | null>(null);

  const queueRef = useRef(new PassQueue(INITIAL_WORLD));
  const historyRef = useRef(new PassHistoryLog());
  const passRef = useRef(0);
  const playingRef = useRef(false);
  /** The passes the last render requests cover; empty in Written (nothing to render) and after a failed render */
  const renderWindowRef = useRef(new RenderWindow());
  const renderStatusRef = useRef<SchedulerStatus>("idle");
  /** After a jump, frames are ignored until the transport reads the target pass */
  const jumpTargetRef = useRef<number | null>(null);
  /** The page's restarts; while one runs, its own stop is not a Stop (the page keeps reading as playing) */
  const restartsRef = useRef<RestartController | null>(null);
  const playheadRef = useRef<HTMLDivElement>(null);

  // Boot: engine, samples, the project, the written pattern with every move off, in one transaction.
  useEffect(() => {
    let mounted = true;
    const subs: Terminable[] = [];
    let renderAhead: RenderAhead | null = null;
    (async () => {
      try {
        const localAudioBuffers = new Map<string, AudioBuffer>();
        // hidden-safe: the frame loop restarts the transport at the region's end, and a hidden tab gets no frames
        const { project, audioContext } = await initializeOpenDAW({
          localAudioBuffers, bpm: BPM, onStatusUpdate: setStatus, frameDriver: "hidden-safe",
        });
        if (!mounted) return;
        setStatus("Loading drum samples…");
        const [kick, snare, hat] = await Promise.all(
          [SAMPLES.kick, SAMPLES.snare, SAMPLES.hat].map((url) => loadAudioFile(audioContext, url)));
        if (!mounted) return;
        const { collections, units } = buildNoteChanceProject(project, { kick, snare, hat }, localAudioBuffers);
        project.editing.modify(() => {
          writeWritten(project.boxGraph, collections);
          applyMoves(project.boxGraph, collections, effectiveMoves(INITIAL_WORLD));
          project.timelineBox.seed.setValue(INITIAL_WORLD.seed);
        });
        await waitForLoadingComplete(project);
        if (!mounted) return;
        const renderErrors = new RenderErrorState();
        renderAhead = new RenderAhead(
          renderPassesFn(project, units, audioContext.sampleRate),
          (next) => {
            renderStatusRef.current = next;
            renderErrors.onStatus(next);
            if (!mounted) return;
            setRenderStatus(next);
            setRenderError(renderErrors.message);
            if (next === "idle") setReadsVersion((version) => version + 1);
          },
          (message) => {
            console.error("Note chance render failed: " + message);
            renderErrors.onError(message);
            renderWindowRef.current.fail(performance.now());
            if (mounted) setRenderError(renderErrors.message);
          });
        subs.push(project.engine.isPlaying.catchupAndSubscribe((owner) => {
          const playing = owner.getValue();
          if (!playing && restartsRef.current?.restarting) return;
          playingRef.current = playing;
          if (!playing) jumpTargetRef.current = null;
          if (mounted) setIsPlaying(playing);
        }));
        setBuilt({ project, collections, renderAhead });
        setStatus("Ready");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error("Failed to initialize: " + message);
        if (mounted) setInitError(message);
      }
    })();
    return () => {
      mounted = false;
      subs.forEach((sub) => sub.terminate());
      renderAhead?.dispose();
    };
  }, []);

  const syncQueue = useCallback(() => {
    setApplied(queueRef.current.applied);
    setPending(queueRef.current.pending);
  }, []);

  /** Writes a world (one transaction, one undo step) and asks for the passes it plays from `fromPass` */
  const applyWorld = useCallback((state: WorldState, fromPass: number) => {
    if (!built) return;
    setJumped(null);
    const { project, collections, renderAhead } = built;
    project.editing.modify(() => {
      applyMoves(project.boxGraph, collections, effectiveMoves(state));
      project.timelineBox.seed.setValue(state.seed);
    });
    if (state.varied) {
      renderAhead.request(fromPass, effectiveMoves(state));
      renderWindowRef.current.set(fromPass, Math.min(PASSES, fromPass + RENDER_WINDOW_PASSES));
    } else {
      renderWindowRef.current.clear();
    }
  }, [built]);

  /** Every control goes through the queue: applied at once while stopped, at the next pass boundary while playing */
  const requestWorld = useCallback((next: WorldState) => {
    const queue = queueRef.current;
    const before = queue.applied;
    const write = queue.request(next, playingRef.current);
    if (write !== null && !sameWorld(write, before)) applyWorld(write, passRef.current);
    syncQueue();
  }, [applyWorld, syncQueue]);

  // A change queued while playing waits for a boundary that never comes once stopped: apply it now
  useEffect(() => {
    if (isPlaying || !built) return;
    const write = settlePending(queueRef.current);
    if (write !== null) {
      applyWorld(write, passRef.current);
      syncQueue();
    }
  }, [isPlaying, built, applyWorld, syncQueue]);

  /** Stopped for good (Stop pressed, or a restart that failed): what the isPlaying subscriber would have done */
  const settleStopped = useCallback(() => {
    playingRef.current = false;
    jumpTargetRef.current = null;
    setIsPlaying(false);
  }, []);

  // The restarts (see restart.ts): a failed one stops the transport and says so; the next one that plays clears it
  useEffect(() => {
    if (!built) return undefined;
    const controller = new RestartController(built.project.engine, {
      onStopped: settleStopped,
      onFailed: (message) => {
        console.error("Note chance restart failed: " + message);
        setRestartError("Restarting playback failed, so playback stopped: " + message);
      },
      onRestarted: () => setRestartError(null),
    });
    restartsRef.current = controller;
    return () => {
      controller.dispose();
      restartsRef.current = null;
    };
  }, [built, settleStopped]);

  const desired = (): WorldState => queueRef.current.pending ?? queueRef.current.applied;

  // The frame loop: the playhead and the pass boundary. React state changes only when the pass does.
  useEffect(() => {
    if (!built) return undefined;
    const { project, renderAhead } = built;
    let lastPass: number | null = null;
    const renderWindow = renderWindowRef.current;
    let lastFrameError: string | null = null;
    const onFrame = () => {
      const position = project.engine.position.getValue();
      const current = passAt(position);
      const intoPass = position - REGION_START_PPQN - current * PASS_PPQN;
      const playhead = playheadRef.current;
      if (playhead !== null) {
        const within = intoPass / PASS_PPQN;
        playhead.style.left = `${(Math.min(1, Math.max(0, within)) * 100).toFixed(3)}%`;
      }
      const restarts = restartsRef.current;
      if (restarts === null || restarts.restarting) return;
      // The end of the region: start over at pass 1 with the count of jumps back at 0
      if (restarts.dueAtEnd(playingRef.current, position, REGION_END_PPQN)) {
        void restarts.restart(REGION_START_PPQN);
        return;
      }
      const target = jumpTargetRef.current;
      if (target !== null) {
        if (current !== target) return;
        jumpTargetRef.current = null;
        lastPass = current;
      }
      const queue = queueRef.current;
      if (current !== lastPass) {
        const previous = lastPass;
        lastPass = current;
        const followsOn = previous !== null && (current === previous + 1 || (previous === PASSES - 1 && current === 0));
        // The pass that just finished goes into the history before anything new is requested (a request from
        // pass 0 at the wrap clears every read)
        if (playingRef.current && followsOn && previous !== null) {
          historyRef.current.push({ pass: previous, state: queue.applied, slots: renderAhead.readFor(previous) });
          setRecords(historyRef.current.records);
        }
        const next = queue.onPass(current, intoPass);
        if (next !== null) {
          applyWorld(next, current);
          syncQueue();
        } else if (queue.applied.varied) {
          if (renderWindow.needsRequest(current, performance.now())) {
            renderAhead.request(current, effectiveMoves(queue.applied));
            renderWindow.set(current, Math.min(PASSES, current + RENDER_WINDOW_PASSES));
          }
        }
        passRef.current = current;
        setPass(current);
      }
      // A failed render cleared the window: ask again for the passes it left without reads
      if (queue.applied.varied && renderWindow.window === null && renderWindow.needsRequest(current, performance.now())) {
        renderAhead.request(current, effectiveMoves(queue.applied));
        renderWindow.set(current, Math.min(PASSES, current + RENDER_WINDOW_PASSES));
      }
      // Render the next window ahead, once the current one has finished rendering
      const window = renderWindow.window;
      if (window !== null && queue.applied.varied && window.to < PASSES
        && current >= window.to - EXTEND_BEFORE_PASSES && renderStatusRef.current === "idle") {
        renderAhead.request(window.to, effectiveMoves(queue.applied));
        renderWindow.set(window.from, Math.min(PASSES, window.to + RENDER_WINDOW_PASSES));
      }
    };
    const frame = AnimationFrame.add(() => {
      try {
        onFrame();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message !== lastFrameError) {
          lastFrameError = message;
          console.error("Note chance frame failed: " + message);
          setFrameError(message);
        }
      }
    });
    return () => frame.terminate();
  }, [built, applyWorld, syncQueue]);

  const handlePlay = useCallback(() => {
    if (!built) return;
    restartsRef.current?.played();
    built.project.engine.play();
  }, [built]);
  // A restart under way would play again: the controller cancels it, and reports the stop if the engine already did
  const handleStop = useCallback(() => {
    if (!built) return;
    const restarts = restartsRef.current;
    if (restarts !== null) restarts.stop(); else built.project.engine.stop(true);
  }, [built]);

  const setVaried = (varied: boolean) => requestWorld({ ...desired(), varied });
  const toggleMove = (id: MoveId) => {
    const base = desired();
    const moves = new Set(base.moves);
    if (moves.has(id)) moves.delete(id); else moves.add(id);
    requestWorld({ ...base, moves });
  };
  const setSeed = (seed: number) => {
    setSeedText(String(seed));
    requestWorld({ ...desired(), seed });
  };
  const commitSeedText = () => {
    const seed = Number.parseInt(seedText, 10);
    if (!Number.isFinite(seed) || seed < 0 || seed > SEED_MAX) {
      setSeedText(String(desired().seed));
      return;
    }
    if (seed !== desired().seed) setSeed(seed);
  };

  const jump = useCallback((record: PassRecord) => {
    if (!built) return;
    const state = queueRef.current.jump(record.pass, record.state);
    jumpTargetRef.current = playingRef.current ? record.pass : null;
    applyWorld(state, record.pass);
    // the target pass renders again; until it lands, the strip's own read stands in (same world, same pass)
    setJumped({ pass: record.pass, slots: record.slots });
    passRef.current = record.pass;
    setPass(record.pass);
    setSeedText(String(state.seed));
    syncQueue();
    const position = REGION_START_PPQN + record.pass * PASS_PPQN;
    // while playing, a seek back would roll the pass anew; a restart plays it as the strip heard it
    const restarts = restartsRef.current;
    if (playingRef.current && restarts !== null) void restarts.restart(position);
    else built.project.engine.setPosition(position);
  }, [built, applyWorld, syncQueue]);

  const shown = pending ?? applied;
  // readsVersion: a finished render changes what readFor returns
  const read = useMemo(
    () => (built && applied.varied ? shownRead(built.renderAhead.readFor(pass), jumped, pass) : null),
    [built, applied, pass, jumped, readsVersion]);
  const rolling = applied.varied && read === null && renderError === null;
  const pageErrors = [initError, renderError, frameError, restartError].filter((message): message is string => message !== null);

  return (
    <Theme appearance="dark" accentColor="amber" radius="medium" style={{ background: "var(--mc-bg)" }}>
      <style>{CONSOLE_STYLES + NOTE_CHANCE_STYLES + HISTORY_STYLES + PAGE_STYLES}</style>
      <GitHubCorner />
      <Container size="3" style={{ padding: "48px 16px 64px" }}>
        <BackLink />
        <header style={{ marginBottom: 28 }}>
          <div className="mc-kicker">MIDI — Note Chance · OpenDAW SDK</div>
          <h1 className="mc-title" style={{ fontSize: "clamp(28px, 4.5vw, 44px)" }}>Same loop, two worlds</h1>
          <p className="mc-intro">
            One drums-and-bass loop, four bars at {BPM} bpm. <strong>Written</strong> plays every note on every pass.{" "}
            <strong>Varied</strong> lets the dice decide on each pass: ghost notes that come and go, hat rolls, a fill
            that turns up now and then, a bass line that ends differently. The seed decides, so a pass you liked can be
            heard again exactly. The grid shows what the engine played, read from an offline render of the next
            passes, not a guess. Changes land on the next pass, like launching a clip. All the MIDI pages are on
            the <a href="/midi-demos.html">MIDI overview</a>.
          </p>
        </header>

        {pageErrors.length > 0 && (
          <Callout.Root color="red" style={{ marginBottom: 16 }}>
            {pageErrors.map((message) => <Callout.Text key={message}>{message}</Callout.Text>)}
          </Callout.Root>
        )}

        <Flex gap="3" align="center" wrap="wrap" style={{ marginBottom: 16 }}>
          <Button size="3" onClick={handlePlay} disabled={!built || isPlaying}><PlayIcon /> Play</Button>
          <Button size="3" variant="soft" onClick={handleStop} disabled={!built || !isPlaying}><StopIcon /> Stop</Button>
          <Flex gap="2" align="center">
            <SegmentedControl.Root value={shown.varied ? "varied" : "written"} disabled={!built}
              onValueChange={(value) => setVaried(value === "varied")} aria-label="World">
              <SegmentedControl.Item value="written">Written</SegmentedControl.Item>
              <SegmentedControl.Item value="varied">Varied</SegmentedControl.Item>
            </SegmentedControl.Root>
            {differs(pending, applied, (state) => state.varied) && <Badge color="amber">next pass</Badge>}
          </Flex>
          <Flex gap="2" align="center">
            <Text as="label" size="2" color="gray" htmlFor="nc-seed">seed</Text>
            <TextField.Root id="nc-seed" type="number" min={0} max={SEED_MAX} value={seedText} disabled={!built}
              style={{ width: 96, fontFamily: "var(--mc-mono)" }}
              onChange={(event) => setSeedText(event.target.value)} onBlur={commitSeedText}
              onKeyDown={(event) => { if (event.key === "Enter") commitSeedText(); }} />
            <Button variant="soft" disabled={!built} onClick={() => setSeed(randomSeed())} aria-label="A new random seed">
              <UpdateIcon />
            </Button>
            {differs(pending, applied, (state) => state.seed) && <Badge color="amber">next pass</Badge>}
          </Flex>
          <span className="nc-counter" style={{ marginLeft: "auto" }} aria-live="off">pass {pass + 1} of {PASSES}</span>
          {!built && !initError && <Text size="1" color="gray">{status}</Text>}
        </Flex>

        <div className="nc-moves" role="group" aria-label="Moves">
          {MOVES.map((move) => {
            const on = shown.moves.has(move.id);
            return (
              <button key={move.id} type="button" className="nc-move" aria-pressed={on}
                aria-disabled={!built || undefined} onClick={() => built && toggleMove(move.id)}>
                <span className="nc-move-name">
                  {move.label}
                  {pending !== null && pending.moves.has(move.id) !== applied.moves.has(move.id)
                    && <Badge color="amber" size="1">next pass</Badge>}
                </span>
                <span className="nc-move-writes">writes: {move.writes}</span>
              </button>
            );
          })}
        </div>
        {!shown.varied && (
          <Text size="1" color="gray" style={{ display: "block", margin: "-8px 0 16px" }}>
            Written plays no move; the switches keep their places for Varied.
          </Text>
        )}

        <section className="nc-panel" style={{ marginBottom: 20 }}>
          <Flex justify="between" align="baseline" wrap="wrap" gap="2">
            <h2 className="nc-head">This pass · {applied.varied ? "Varied" : "Written"}</h2>
            {rolling && <Text size="1" color="gray" role="status">rolling the dice…</Text>}
          </Flex>
          <NoteChanceGrid slots={slotsFor(applied.moves)} read={read} written={!applied.varied} playheadRef={playheadRef} />
          <NoteChanceLegend />
        </section>

        <section className="nc-panel">
          <h2 className="nc-head">Last passes · newest on top · click one to hear it again</h2>
          <PassHistory records={records} onJump={jump} />
          <Text size="1" color="gray" style={{ display: "block", marginTop: 10 }}>
            The seed's {PASSES} passes, then again: the region is {PASSES} passes long and the loop wraps at its end.
            {renderStatus !== "idle" && " Rendering the next passes…"}
          </Text>
        </section>

        <section className="mc-anchors">
          <h2 className="mc-anchors-head">SDK reference</h2>
          <Text size="2" weight="bold" style={{ display: "block", marginTop: 16 }}>Chance, ratchets and groups:</Text>
          <Code size="2" style={CODE_BLOCK_STYLE}>
{`project.editing.modify(() => {
  NoteEventFeatures.writeChance(note, 40);       // plays on 40 % of passes
  NoteEventFeatures.writePlayCount(hat, 4);      // a ratchet: four hits in the note's length
  NoteEventFeatures.writePlayCurve(hat, 0.5);    // ...accelerating
  project.timelineBox.seed.setValue(4711);       // the same seed rolls the same passes (with fixed note uuids)
});

// A group: NoteEventFeatures.group(notes, mode) makes the group box under a RANDOM uuid, and a group's
// roll is keyed by that uuid, so the same seed would roll differently after a reload. This page makes
// the group box itself under a fixed uuid, then moves each note into it as group() does:
project.editing.modify(() => {
  const group = NoteEventGroupBox.create(boxGraph, fixedUuid("note-chance:group:fill"), box => {
    box.mode.setValue(NoteEventFeatures.GroupMode.PlayAll);  // all or none (PlayOne: one of them)
    box.chance.setValue(35);
  });
  for (const note of fillNotes) {
    NoteEventFeatures.clearRandom(note);
    note.group.refer(group);
  }
});`}
          </Code>
          <p>
            A roll is keyed by the seed, the note's timeline position, the note box's uuid and how many times the
            transport has jumped back since Play: a loop area's wrap or a seek back rolls every note anew. This page
            loops a 4-bar collection inside a region {PASSES} passes long and never jumps back while playing: the end
            of the region, and a history jump while playing, stop, wait until the engine has stopped, then play again
            (a short gap), so a history strip replays the pass it shows. Every note and group box has a fixed uuid,
            so a seed plays the same variation after a reload.
          </p>
        </section>
        <MoisesLogo />
      </Container>
    </Theme>
  );
}

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(<NoteChanceDemo />);
}
