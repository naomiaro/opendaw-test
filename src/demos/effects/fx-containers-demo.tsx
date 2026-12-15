/**
 * FX Containers demo: the five effect containers of the SDK, one main use each, on one project. Every section is a
 * Tape with its source and a container recipe built at load (`buildRecipe`); the selected tab's unit is soloed, so
 * switching tabs while playing switches what you hear. Bypass A/B flips the selected container's `enabled` field.
 * Each container is drawn as device-panel rows (`ContainerDevice`), the selected effect's parameters beside it
 * (`EffectSidePanel`); the Bundler adds its macro list, the Frequency Split its spectrum and crossovers.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Option } from "@opendaw/lib-std";
import { PPQN } from "@opendaw/lib-dsp";
import type { AudioUnitBox } from "@opendaw/studio-boxes";
import { AudioCompositeAdapter, AudioFxBundlerDeviceBoxAdapter, FrequencySplitBoxAdapter } from "@opendaw/studio-adapters";
import type { EffectBox, Project } from "@opendaw/studio-core";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { AudioAttribution } from "@/components/AudioAttribution";
import { TransportControls } from "@/components/TransportControls";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { loadTracksFromFiles } from "@/lib/trackLoading";
import { getAudioExtension } from "@/lib/audioUtils";
import { usePlaybackPosition } from "@/hooks/usePlaybackPosition";
import { useTransportControls } from "@/hooks/useTransportControls";
import { CONSOLE_STYLES, CODE_BLOCK_STYLE } from "@/lib/design/consoleTheme";
import { SECTIONS, buildRecipe, type SectionId } from "@/lib/fxContainerRecipes";
import { ContainerDevice, type ContainerAdapter } from "./fxContainers/ContainerDevice";
import { EffectSidePanel } from "./fxContainers/EffectSidePanel";
import { BundlerMacroList } from "./fxContainers/BundlerMacroList";
import { SplitSpectrum } from "./fxContainers/SplitSpectrum";
import "@radix-ui/themes/styles.css";
import { Button, Callout, Code, Container, Flex, Tabs, Text, Theme } from "@radix-ui/themes";

const BPM = 120;

/** What to try in each section: the knobs that make its point */
const TRY: Record<SectionId, string> = {
  "bundler": "Turn the Space macro: the Delay's feedback and the Reverb's wet rise while the Crusher's mix falls (its "
    + "range is reversed). Dry blends the untouched guitar back in, beside the chain.",
  "composite": "Entry 1 is empty (the clean drums), Entry 2 a hard Compressor. Raise Entry 2's gain to push the "
    + "squashed copy under the clean one; solo or mute an entry to hear each alone.",
  "frequency-split": "Only the Mid band is crushed (a Crusher at 6 bits). Drag the crossover lines, try 2 / 3 / 4 bands, and "
    + "solo a band to hear what it holds.",
  "mid-side": "The Side layer is raised 3 dB, so the piano sounds wider than it was recorded, and carries a low cut "
    + "(the Revamp's High Pass · Enabled switch, on, at 150 Hz) so the width stays out of the bass. Side gain down narrows the image; mute Side "
    + "for mono, solo Mid or Side to hear each part.",
  "stereo-split": "Left and Right each hold a Delay with a different time, so the echoes bounce between the speakers. "
    + "Change either Delay's time, or pan a channel's layer.",
};

const PAGE_STYLES = `
.fx-head { font-family: var(--mc-mono); font-size: 11px; font-weight: 600; letter-spacing: 0.18em;
  text-transform: uppercase; color: var(--mc-label); margin: 0 0 8px; }
.fx-layout { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 1px; background: var(--mc-line);
  border: 1px solid var(--mc-line); border-radius: 4px; overflow: hidden; }
@media (max-width: 880px) { .fx-layout { grid-template-columns: minmax(0, 1fr); } }
.fx-cell { background: var(--mc-panel); padding: 16px 18px; min-width: 0; }
.fx-transport { border: 1px solid var(--mc-line); border-radius: 4px; background: var(--mc-panel); padding: 12px 16px;
  margin-bottom: 20px; }
.fx-container-device select:focus-visible, .fx-container-device button:focus-visible,
.fx-cell select:focus-visible { outline: 2px solid var(--mc-amber); outline-offset: 2px; }
`;

interface Section {
  id: SectionId;
  unit: AudioUnitBox;
  adapter: ContainerAdapter;
}

interface Built {
  project: Project;
  audioContext: AudioContext;
  sections: ReadonlyArray<Section>;
}

const containerAdapterOf = (project: Project, container: EffectBox): ContainerAdapter => {
  const adapter = project.boxAdapters.optAdapter(container).unwrap("the container has no adapter");
  if (adapter instanceof AudioCompositeAdapter || adapter instanceof AudioFxBundlerDeviceBoxAdapter) return adapter;
  throw new Error("not a container adapter: " + container.name);
};

/** The selected container's `enabled` field, read live */
function useEnabled(adapter: ContainerAdapter | null): boolean {
  const [enabled, setEnabled] = useState(true);
  useEffect(() => {
    if (adapter === null) return undefined;
    const subscription = adapter.enabledField.catchupAndSubscribe(field => setEnabled(field.getValue()));
    return () => subscription.terminate();
  }, [adapter]);
  return enabled;
}

/** The transport row. Its own component, so the position it re-renders on every frame stays here. */
const Transport: React.FC<{ project: Project; audioContext: AudioContext; adapter: ContainerAdapter }> = (
  { project, audioContext, adapter },
) => {
  const { currentPosition, isPlaying, pausedPositionRef } = usePlaybackPosition(project);
  const { handlePlay, handlePause, handleStop } = useTransportControls({ project, audioContext, pausedPositionRef });
  const enabled = useEnabled(adapter);
  const toggleBypass = () => project.editing.modify(() => adapter.enabledField.setValue(!enabled));
  return (
    <Flex className="fx-transport" gap="4" align="center" wrap="wrap">
      <TransportControls isPlaying={isPlaying} currentPosition={currentPosition} bpm={BPM}
                         onPlay={handlePlay} onPause={handlePause} onStop={handleStop} />
      <Flex gap="2" align="center" style={{ marginLeft: "auto" }}>
        <Text size="1" style={{ fontFamily: "var(--mc-mono)", color: "var(--mc-label)", letterSpacing: "0.14em" }}>
          A/B
        </Text>
        <Button variant={enabled ? "soft" : "solid"} color={enabled ? "gray" : "amber"} aria-pressed={!enabled}
                onClick={toggleBypass} data-bypass={enabled ? "off" : "on"}>
          {enabled ? "Bypass container" : "Bypassed: dry source"}
        </Button>
      </Flex>
    </Flex>
  );
};

const SectionView: React.FC<{ built: Built; section: Section; index: number }> = ({ built, section, index }) => {
  const { project, audioContext } = built;
  const meta = SECTIONS.find(entry => entry.id === section.id)!;
  const [selected, setSelected] = useState<EffectBox | null>(null);
  const onGone = useCallback(() => setSelected(null), []);
  const selectedOption = useMemo(() => Option.wrap(selected), [selected]);
  const bundler = section.adapter instanceof AudioFxBundlerDeviceBoxAdapter ? section.adapter.box : null;
  return (
    <section aria-labelledby={`fx-${section.id}-title`}>
      <h2 id={`fx-${section.id}-title`} className="fx-head">
        {String(index + 1).padStart(2, "0")} · {meta.title} · {meta.use} · {meta.source.replace(/^.*\//, "")}
      </h2>
      <p className="mc-prose" style={{ margin: "0 0 14px", maxWidth: "68ch", color: "var(--mc-muted)" }}>
        {TRY[section.id]}
      </p>
      {section.id === "frequency-split" && (
        <Text as="p" size="1" color="gray" style={{ margin: "0 0 14px", maxWidth: "68ch" }}>
          Measured on this SDK: a split with no effects in it returns its input to within float rounding (the
          difference peaks near −144 dBFS), where the manual says bit-identical.
        </Text>
      )}
      <div className="fx-layout">
        <div className="fx-cell fx-container-device">
          <ContainerDevice project={project} adapter={section.adapter} selected={selectedOption} onSelect={setSelected}
                           meters={project.liveStreamReceiver} />
          {bundler !== null && (
            <div style={{ marginTop: 20 }}>
              <h3 className="fx-head">Macros</h3>
              <BundlerMacroList project={project} bundler={bundler} />
            </div>
          )}
          {section.adapter instanceof FrequencySplitBoxAdapter && (
            <div style={{ marginTop: 16 }}>
              <SplitSpectrum project={project} adapter={section.adapter} spectrum={project.liveStreamReceiver}
                             sampleRate={audioContext.sampleRate} />
            </div>
          )}
        </div>
        <div className="fx-cell">
          <h3 className="fx-head">Selected effect</h3>
          <EffectSidePanel project={project} box={selected} bundler={bundler} onGone={onGone} />
        </div>
      </div>
    </section>
  );
};

const App: React.FC = () => {
  const [built, setBuilt] = useState<Built | null>(null);
  const [status, setStatus] = useState("Starting engine…");
  const [initError, setInitError] = useState<string | null>(null);
  const [tab, setTab] = useState<SectionId>("bundler");

  useEffect(() => {
    let mounted = true;
    (async () => {
      const localAudioBuffers = new Map<string, AudioBuffer>();
      const { project, audioContext } = await initializeOpenDAW({ localAudioBuffers, bpm: BPM, onStatusUpdate: setStatus });
      if (!mounted) return;
      const extension = getAudioExtension();
      const files = SECTIONS.map(({ title, source }) => ({
        name: title,
        file: `/audio/${source}${source.includes(".") ? "" : `.${extension}`}`,
      }));
      const tracks = await loadTracksFromFiles(project, audioContext, files, localAudioBuffers, {
        autoSetLoopEnd: false,
        onProgress: (current, total, name) => mounted && setStatus(`Loading ${name} (${current}/${total})…`),
      });
      if (!mounted) return;
      if (tracks.length !== SECTIONS.length) throw new Error(`loaded ${tracks.length} of ${SECTIONS.length} sources`);
      // Loop over the shortest source, so every section plays through the whole loop
      const loopSeconds = Math.min(...Array.from(localAudioBuffers.values(), buffer => buffer.duration));
      const containers = project.editing.modify(() => {
        project.timelineBox.loopArea.from.setValue(0);
        project.timelineBox.loopArea.to.setValue(Math.round(PPQN.secondsToPulses(loopSeconds, BPM)));
        project.timelineBox.loopArea.enabled.setValue(true);
        return SECTIONS.map(({ id }, index) => buildRecipe(project, id, tracks[index].audioUnitBox).container);
      }).unwrap("the recipes were not built");
      const sections = SECTIONS.map(({ id }, index) => ({
        id, unit: tracks[index].audioUnitBox, adapter: containerAdapterOf(project, containers[index]),
      }));
      setBuilt({ project, audioContext, sections });
      setStatus("Ready");
    })().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error("Failed to initialize: " + message);
      if (mounted) setInitError(message);
    });
    return () => { mounted = false; };
  }, []);

  // The selected tab's unit is the only one heard: one transaction sets every unit's solo
  useEffect(() => {
    if (built === null) return;
    built.project.editing.modify(() => built.sections.forEach(section => section.unit.solo.setValue(section.id === tab)));
  }, [built, tab]);

  const current = built?.sections.find(section => section.id === tab) ?? null;

  return (
    <Theme appearance="dark" accentColor="amber" radius="medium" style={{ background: "var(--mc-bg)" }}>
      <style>{CONSOLE_STYLES + PAGE_STYLES}</style>
      <GitHubCorner />
      <Container size="4" style={{ padding: "48px 16px 64px" }}>
        <BackLink />
        <header style={{ marginBottom: 28 }}>
          <div className="mc-kicker">Effects — FX Containers · OpenDAW SDK</div>
          <h1 className="mc-title" style={{ fontSize: "clamp(28px, 4.5vw, 44px)" }}>Five containers, five uses</h1>
          <p className="mc-intro">
            An effect container holds other effects and decides how the signal moves through them. The SDK ships five:
            the <strong>FX Bundler</strong> wraps a chain into one device with macros, the <strong>FX Composite</strong>{" "}
            runs layers in parallel, the <strong>Frequency Split</strong> splits the signal into bands, the{" "}
            <strong>Mid/Side Split</strong> into centre and width, the <strong>Stereo Split</strong> into left and
            right. Each tab below is one container doing its main job on its own source. Press Play, switch tabs while
            it plays, and use A/B to hear the dry source against the container.
          </p>
        </header>

        {initError !== null && (
          <Callout.Root color="red" role="alert" style={{ marginBottom: 16 }}>
            <Callout.Text><strong>Initialization failed:</strong> {initError}</Callout.Text>
          </Callout.Root>
        )}
        {built === null && initError === null && <Text as="p" color="gray" role="status">{status}</Text>}

        {built !== null && current !== null && (
          <>
            <Transport project={built.project} audioContext={built.audioContext} adapter={current.adapter} />
            <Tabs.Root value={tab} onValueChange={value => setTab(value as SectionId)}>
              <Tabs.List aria-label="Containers">
                {SECTIONS.map(({ id, title }) => <Tabs.Trigger key={id} value={id}>{title}</Tabs.Trigger>)}
              </Tabs.List>
              {built.sections.map((section, index) => (
                <Tabs.Content key={section.id} value={section.id} style={{ paddingTop: 20 }}>
                  <SectionView built={built} section={section} index={index} />
                </Tabs.Content>
              ))}
            </Tabs.Root>
          </>
        )}

        <section className="mc-anchors">
          <h2 className="mc-anchors-head">SDK reference</h2>
          <Text size="2" weight="bold" style={{ display: "block", marginTop: 16 }}>Insert a container, fill a cell:</Text>
          <Code size="2" style={CODE_BLOCK_STYLE}>
{`const chain = audioEffectsFieldOf(project, audioUnitBox);       // resolved outside the transaction
project.editing.modify(() => {
  const split = project.api.insertEffect(chain, EffectFactories.FrequencySplit) as FrequencySplitBox;
  // a container's layers or bands are AudioEffectCompositeCellBoxes on its \`entries\` field;
  // each cell has its own effect chain, \`cell.audioEffects\`
  const [, mid] = IndexedBox.collectIndexedBoxes(split.entries) as AudioEffectCompositeCellBox[];
  project.api.insertEffect(mid.audioEffects, EffectFactories.Crusher);
});`}
          </Code>
          <Text size="2" weight="bold" style={{ display: "block", marginTop: 16 }}>A macro on an FX Bundler:</Text>
          <Code size="2" style={CODE_BLOCK_STYLE}>
{`project.editing.modify(() => {
  const macro = FxBundler.createMacro(bundlerBox);
  macro.label.setValue("Space");
  const mapping = FxBundler.map(macro, delayFeedback.field);
  // min / max are offsets in the target's normalized range: the engine plays
  // clamp(knob + min + (max - min) * macro, 0, 1). Min above Max reverses the direction.
  mapping.min.setValue(0);
  mapping.max.setValue(0.5);
  macro.value.setValue(0.75);
});`}
          </Code>
          <p>
            No SDK call adds a layer to an FX Composite or changes a Frequency Split's band count: the page creates and
            deletes <code>AudioEffectCompositeCellBox</code>es on the container's <code>entries</code> itself
            (<code>src/lib/fxContainers.ts</code>). The engine does not keep the crossovers in order either; the
            spectrum's lines keep a minimum gap between them, as a UI rule.
          </p>
        </section>
        <AudioAttribution stems="Drum" />
        <MoisesLogo />
      </Container>
    </Theme>
  );
};

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(<App />);
}
