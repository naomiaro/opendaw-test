# Editing, Fades & Automation

> **Skip if:** you're not implementing timeline editing, fades, or parameter automation
> **Prerequisites:** Chapter 04 (Box System), Chapter 08 (Recording)

## Table of Contents

- [Track Editing Capabilities](#track-editing-capabilities)
  - [1. Splitting/Cutting Audio Regions](#1-splittingcutting-audio-regions)
  - [2. Moving Audio Regions](#2-moving-audio-regions)
  - [3. Trimming Audio Regions](#3-trimming-audio-regions)
  - [4. Copying Regions](#4-copying-regions)
  - [5. Region Properties](#5-region-properties)
  - [6. Region-Aware Waveform Visualization](#6-region-aware-waveform-visualization)
- [Complete Editing Workflow Examples](#complete-editing-workflow-examples)
- [Important Notes](#important-notes)
- [Demo Implementation](#demo-implementation)
- [Clip Fades](#clip-fades)
  - [AudioRegionBox Fading Schema](#audioregionbox-fading-schema)
  - [Setting Fades](#setting-fades)
  - [Slope Values and Curve Types](#slope-values-and-curve-types)
  - [How Fades Work Internally](#how-fades-work-internally)
  - [Critical: Fades Are Relative to Region Position](#critical-fades-are-relative-to-region-position)
  - [Region Sorting When Positions Match](#region-sorting-when-positions-match)
- [Advanced: Track Automation](#advanced-track-automation)
  - [Core Concepts](#core-concepts)
  - [Creating Automation Tracks](#creating-automation-tracks)
  - [Event Index (Ordering Tiebreaker)](#event-index-ordering-tiebreaker)
  - [Critical: Event Positions Are Region-Local](#critical-event-positions-are-region-local)
  - [Interpolation Types](#interpolation-types)
  - [Clearing and Replacing Automation Events](#clearing-and-replacing-automation-events)
  - [Effect Parameter Automation](#effect-parameter-automation)
  - [Server Persistence (JSON Data Model)](#server-persistence-json-data-model)
  - [Differences from Tempo Automation](#differences-from-tempo-automation)
  - [Live Automation Recording](#live-automation-recording)
- [Advanced: Clean Edits & Zero Crossings](#advanced-clean-edits--zero-crossings)
  - [Why Edits Click](#why-edits-click)
  - [How DAWs Handle This](#how-daws-handle-this)
  - [Volume Automation Crossfades](#volume-automation-crossfades)
  - [SDK Notes](#sdk-notes)

---

## Track Editing Capabilities

### 1. Splitting/Cutting Audio Regions

OpenDAW provides robust support for splitting audio regions at specific positions.

#### API: `RegionEditing.cut()`

**Method Signature:**
```typescript
export const cut = <REGION extends AnyRegionBoxAdapter>(
    region: REGION,
    cut: ppqn,               // Position where to cut (in PPQN units)
    consolidate: boolean     // Whether to consolidate after cutting
): Option<REGION>
```

**How It Works:**
- Cuts a region at the specified position (in PPQN - Pulses Per Quarter Note)
- Creates two regions: one from start to cut point, another from cut point to end
- For loopable regions, properly handles `loopOffset` and `loopDuration` to maintain loop integrity
- The `consolidate` parameter determines if the new region should share or copy the underlying event collection
- An audio region's fades stay on the outer edges: the left piece keeps the fade-in and gets no fade-out, the right
  piece gets no fade-in and keeps the fade-out, each clamped to its piece's duration (`RegionEditing.clip` does the same)
- Generic over the input region type — the returned region (when present) has the same concrete adapter type as the input (e.g. `AudioRegionBoxAdapter` in, `AudioRegionBoxAdapter` out)
- Returns `Option<REGION>`:
  - `Option.wrap(rightHandRegion)` when the cut succeeds — the **newly created** region (the right-hand piece). The original region is mutated in place to be the left-hand piece.
  - `Option.None` when the cut position is outside the region's range (`cut <= region.position` or `cut >= region.complete`) — no edit is performed.

Callers that only need the side effect can ignore the return value. Callers that want to chain operations on the right-hand piece (apply a fade, set a label, copy to another track) can `.unwrap()` the returned Option.

#### `RegionEditing.changeSpeed(region, factor): boolean`

Plays a region faster or slower by re-timing its content: factor `2` is twice as fast in half the length, `0.5` half as
fast in twice the length. The region's position stays.

```typescript
project.editing.modify(() => {
  if (RegionEditing.canChangeSpeed(region)) RegionEditing.changeSpeed(region, 2);
});
```

- Works on note regions and on audio regions with warp markers. Every other region returns `false` and is left as it is.
- A note region is consolidated first, so a mirrored region stops sharing its events; then its notes, `duration`,
  `loopDuration` and `loopOffset` are scaled, rounded to whole pulses.
- An audio region's warp markers are moved (rounded to whole pulses); its fades, `duration`, `loopDuration` and
  `loopOffset` are scaled.
- A `factor` that is not a finite positive number throws.
- A factor below 1 lengthens the region and checks nothing after it, so it can run into the next region on the track.
  Check that the range from the region's current end to its new end is free first (`RegionOverlap.hasSpace`). An overlap
  that stays is trimmed by `project.copy()`, so an export loses the end of the slowed region.
- Two warp markers that round onto the same pulse make the edit throw, and the failed edit is not rolled back
  (chapter 18, warp markers).

**Example Usage:**
```typescript
import { RegionEditing } from "@opendaw/studio-adapters";

// From the OpenDAW timeline UI
editing.modify(() =>
    regionSelection.selected()
        .slice()
        .forEach(region => RegionEditing.cut(region, pointerPulse, !event.shiftKey))
)
```

**User Interaction in OpenDAW:**
- Triggered by **Cmd+Click** (Mac) or **Ctrl+Click** (Windows/Linux) on a region in the timeline
- Hold **Shift** to prevent consolidation (share the same audio data)

### 2. Moving Audio Regions

Audio regions can be moved both horizontally (along the timeline) and vertically (between tracks).

#### Programmatic Movement

The simplest way to move a region is by modifying its `position` field:

```typescript
editing.modify(() => {
    audioRegion.box.position.setValue(newPositionInPPQN)
})
```

#### Advanced Movement with RegionMoveModifier

**Features:**

##### Drag Regions Along the Timeline

Move a region to a new position on the same track:

```typescript
import { PPQN } from "@opendaw/lib-dsp";

// Move region forward by 4 beats
const moveAmount = PPQN.secondsToPulses(1, bpm); // 1 second at given BPM

editing.modify(() => {
  const currentPosition = regionBox.position.getValue();
  regionBox.position.setValue(currentPosition + moveAmount);
});
```

##### Move Regions Between Tracks

Transfer a region from one track to another:

```typescript
// Move region to a different track
editing.modify(() => {
  // Remove from current track
  region.box.regions.defer();

  // Add to target track
  region.box.regions.refer(targetTrack.box.regions);

  // Optionally adjust position
  region.box.position.setValue(newPosition);
});
```

##### Copy Mode (Alt Key)

Create a copy of a region instead of moving it:

```typescript
// Copy region to new position
const copiedRegion = originalRegion.copyTo({
  position: newPosition,
  target: targetTrack.box.regions  // Optional: different track's region collection
});

// Copy maintains all properties: loopOffset, loopDuration, gain, etc.
```

##### Snapping to Grid

Snap positions to musical grid (bars, beats, subdivisions):

```typescript
import { PPQN } from "@opendaw/lib-dsp";

// Helper function to snap to grid
function snapToGrid(position: number, gridSize: number): number {
  return Math.round(position / gridSize) * gridSize;
}

// Example: Snap to quarter note
const { Quarter } = PPQN; // Always 960
const snappedPosition = snapToGrid(dragPosition, Quarter);

editing.modify(() => {
  regionBox.position.setValue(snappedPosition);
});

// Example: Snap to bar (4 beats in 4/4 time)
const bar = Quarter * 4; // 3840 PPQN
const snappedToBar = snapToGrid(dragPosition, bar);
```

##### Multiple Region Selection

Move multiple selected regions together:

```typescript
import { PPQN } from "@opendaw/lib-dsp";

// Track which regions are selected
const selectedRegions: AudioRegionBox[] = [region1, region2, region3];

// Move all selected regions by the same delta
const delta = PPQN.secondsToPulses(2, bpm);

editing.modify(() => {
  selectedRegions.forEach(region => {
    const currentPos = region.position.getValue();
    region.position.setValue(currentPos + delta);
  });
});
```

**Complete Interactive Movement Example:**

```typescript
import { PPQN } from "@opendaw/lib-dsp";

// Example: Click and drag to move a region
const handleRegionDragStart = (region: AudioRegionBox, startX: number) => {
  const startPosition = region.position.getValue();

  const handleMouseMove = (e: MouseEvent) => {
    // Convert pixel delta to PPQN delta
    const pixelDelta = e.clientX - startX;
    const secondsDelta = (pixelDelta / canvasWidth) * maxDuration;
    const ppqnDelta = PPQN.secondsToPulses(secondsDelta, bpm);

    let newPosition = startPosition + ppqnDelta;

    // Optional: Snap to grid
    if (snapEnabled) {
      newPosition = snapToGrid(newPosition, snapGridSize);
    }

    // Clamp to prevent negative positions
    newPosition = Math.max(0, newPosition);

    project.editing.modify(() => {
      region.position.setValue(newPosition);
    });
  };

  const handleMouseUp = () => {
    window.removeEventListener('mousemove', handleMouseMove);
    window.removeEventListener('mouseup', handleMouseUp);
  };

  window.addEventListener('mousemove', handleMouseMove);
  window.addEventListener('mouseup', handleMouseUp);
};
```

### 3. Trimming Audio Regions

Regions can be trimmed from both the start and end points.

#### Trimming the Start (Moving In-Point)

```typescript
// Trim start by adjusting position, duration, and loopOffset atomically
editing.modify(() => {
    const delta = trimAmount // Amount to trim in PPQN
    region.box.position.setValue(region.position + delta)
    region.box.duration.setValue(region.duration - delta)
    region.box.loopOffset.setValue((region.loopOffset + delta) % region.loopDuration)
})
```

**UI Interaction:**
- Drag the left edge of a region
- Hold **Ctrl** for aligned mode (all selected regions align)

#### Trimming the End (Moving Out-Point)

```typescript
// Trim end by adjusting duration
editing.modify(() => {
    region.box.duration.setValue(newDuration)
})
```

**UI Interaction:**
- Drag the right edge of a region

### 4. Copying Regions

Regions can be duplicated with optional parameters:

```typescript
const newRegion = audioRegion.copyTo({
    target: targetTrack.box.regions,  // Optional: different track's region collection
    position: newPosition,            // Optional: different position
    duration: newDuration,            // Optional: different duration
    loopOffset: newLoopOffset,        // Optional: different loop offset
    loopDuration: newLoopDuration     // Optional: different loop duration
})
```

### 5. Region Properties

Each audio region has the following editable properties:

```typescript
// AudioRegionBox fields
{
    position: Int32Field        // Timeline start position in PPQN (when to play)
    duration: Float32Field      // Timeline duration — PPQN in Musical timeBase, seconds in Seconds
    loopOffset: Float32Field    // Audio file offset — same unit as duration
    loopDuration: Float32Field  // Audio playback duration — same unit as duration
    gain: Float32Field          // Region gain in dB (decibel constraint, −∞…+24, 0 = unity)
    mute: BooleanField          // Mute state
    label: StringField          // Region name
    hue: Int32Field             // Color
}
```

**Note:** All time values are in PPQN units (960 per quarter note). Convert using `PPQN.pulsesToSeconds()` and `PPQN.secondsToPulses()` to work with seconds.

**Important Distinction - Position vs LoopOffset:**

- **`position` and `duration`**: Define WHERE the region sits on the timeline (when it plays)
  - Controls the region's placement on the timeline
  - Determines when the region starts and how long it occupies on the timeline

- **`loopOffset` and `loopDuration`**: Define WHICH part of the audio file is played
  - Controls which portion of the source audio file is used
  - Determines where in the audio file to start reading and how much to read

**Example (values shown in seconds for clarity, but stored as PPQN):**
```typescript
// Original region (before split):
// position=0s (0 PPQN), duration=230s (442560 PPQN)
// loopOffset=0s (0 PPQN), loopDuration=230s (442560 PPQN)
// → Plays the entire 230-second audio file starting at timeline position 0

// After splitting at 90 seconds (173520 PPQN):
// Left region:  position=0s, duration=90s, loopOffset=0s, loopDuration=90s
// Right region: position=90s, duration=140s, loopOffset=90s, loopDuration=140s

// If you move the right region to timeline position 120s:
// Right region: position=120s, duration=140s, loopOffset=90s, loopDuration=140s
// → Timeline position changed to 120s, but it still plays audio from 90-230s of the file
// → loopOffset stays at 90s because it defines WHICH audio plays, not WHEN
```

**Understanding loopDuration (Critical Concept):**

`loopDuration` acts as a **"coordinate system"** for mapping PPQN time to audio content. It defines the PPQN equivalent of the audio content duration and must match the actual time length of the audio being played.

**Why loopDuration Stays Constant When Cutting:**

When `RegionEditing.cut()` splits a region, `loopDuration` is intentionally **NOT** updated. Instead, only `loopOffset` and `duration` change. This works because OpenDAW's audio engine clamps the playback range based on each region's `duration`, even though both regions reference the same `loopDuration`.

**Example: Cutting a 10-second region at 5 seconds:**

Before cut:
```typescript
position: 0, duration: 9600 PPQN (10s), loopOffset: 0, loopDuration: 9600 PPQN
→ Plays audio frames 0% to 100% (full 10 seconds)
```

After cut at 4800 PPQN (5 seconds):
```typescript
// First region
position: 0, duration: 4800 PPQN (5s), loopOffset: 0, loopDuration: 9600 PPQN
→ resultEndValue = 4800 / 9600 = 0.5
→ Plays audio frames 0% to 50% (first 5 seconds) ✓

// Second region
position: 4800, duration: 4800 PPQN (5s), loopOffset: 4800, loopDuration: 9600 PPQN
→ resultStartValue = 4800 / 9600 = 0.5
→ Plays audio frames 50% to 100% (last 5 seconds) ✓
```

The `loopDuration` provides the reference length (9600 PPQN = 10 seconds), while `duration` and `loopOffset` select which portion to play.

**Why Pitch Depends on loopDuration:**

OpenDAW calculates playback speed using:
```typescript
stepSize = (audioFrameEnd - audioFrameStart) / outputBufferSize
```

Where:
- `audioFrameEnd = audioFileFrames * (resultEndValue)`
- `resultEndValue` is calculated from `loopDuration`

If you manually change `loopDuration` to a value that doesn't match the audio content's actual duration in PPQN:
- The resultStartValue/resultEndValue fractions become incorrect
- This causes the wrong stepSize calculation
- Wrong stepSize = unintended time-stretching/pitch-shifting on a region that isn't supposed to be stretched. (If you actually *want* a region to stretch or change pitch, don't do it by lying about `loopDuration` — attach a play-mode box and use warp markers instead. See [Ch. 18 — Time & Pitch](./18-time-and-pitch.md).)

**Example of incorrect loopDuration:**
```typescript
// Audio is actually 10 seconds, but you set loopDuration to 5 seconds:
loopDuration: 4800 PPQN  // Wrong! Should be 9600
→ System thinks it only has 5 seconds of audio to stretch across 10 seconds
→ stepSize becomes 0.5 (half speed)
→ Result: Audio plays at half speed = pitch down by one octave
```

**Important Rules:**

1. **When creating a region:** Set `loopDuration = PPQN.secondsToPulses(audioContentDuration, bpm)`
2. **When cutting a region:** Do NOT change `loopDuration` - it stays constant as the coordinate system
3. **When looping:** Set `duration` as a multiple of `loopDuration` (e.g., `duration = loopDuration * 2` for 2 loops)
4. **Never manually modify `loopDuration`** to "stretch" audio — use a play-mode box (PitchStretch / TimeStretch) instead. See [Ch. 18 — Time & Pitch](./18-time-and-pitch.md).

### 6. Region-Aware Waveform Visualization

When building a UI with split regions, waveforms need to be rendered based on timeline position to show gaps and splits correctly.

#### Timeline-Based Rendering

Render waveforms by specifying both the canvas position (where to draw) and the audio position (which audio to show):

```typescript
import { PPQN } from "@opendaw/lib-dsp";

// For each region in the track
regions.forEach(region => {
  // Calculate timeline position (WHERE on the canvas)
  const regionStartSeconds = PPQN.pulsesToSeconds(region.position, bpm);
  const regionDurationSeconds = PPQN.pulsesToSeconds(region.duration, bpm);

  const x0 = Math.floor((regionStartSeconds / maxDuration) * canvas.width);
  const x1 = Math.floor(((regionStartSeconds + regionDurationSeconds) / maxDuration) * canvas.width);

  // Calculate which audio to show (WHICH part of the audio file)
  const loopOffsetSeconds = PPQN.pulsesToSeconds(region.loopOffset, bpm);

  // Use region.duration (not loopDuration) to determine how much audio to show
  const u0 = Math.floor((loopOffsetSeconds / audioBuffer.duration) * peaks.numFrames);
  const u1 = Math.floor(((loopOffsetSeconds + regionDurationSeconds) / audioBuffer.duration) * peaks.numFrames);

  // Render peaks from frames u0-u1 to canvas positions x0-x1
  PeaksPainter.renderPixelStrips(context, peaks, channel, {
    x0, x1,  // Canvas pixel positions
    y0, y1,  // Vertical position
    u0, u1,  // Frame indices in peaks data
    v0: -1, v1: 1  // Amplitude range
  });
});
```

**Key Points:**

1. **Calculate canvas positions from timeline time** - Use `position` and `duration` to determine where on the canvas to draw (x0, x1)
2. **Use `loopOffset` for audio selection** - Tells you which part of the audio file to show (u0, u1 frame indices)
3. **Use `region.duration` (not `loopDuration`)** - For calculating how much audio to display
4. **Gaps appear automatically** - When regions don't fill the timeline, gaps show as black space

**Example Implementation:**

See `src/hooks/useWaveformRendering.ts` for a complete React hook implementation that:
- Subscribes to region changes
- Renders waveforms with region awareness
- Handles canvas resizing and repainting
- Shows gaps when regions are moved

---

## Complete Editing Workflow Examples

Here are practical examples for common editing operations:

### Example 1: Split a Drum Region

```typescript
import { RegionEditing } from "@opendaw/studio-adapters"
import { PPQN } from "@opendaw/lib-dsp"

const { Quarter } = PPQN; // Always 960

// Split at bar 8 (4/4 time)
const bar8Position = Quarter * 4 * 8 // 30720 PPQN

editing.modify(() => {
    RegionEditing.cut(drumRegion, bar8Position, true)
})
```

### Example 2: Move a Vocal Region

```typescript
import { PPQN } from "@opendaw/lib-dsp"

const { Quarter } = PPQN; // Always 960

// Move to start at bar 4
const bar4Position = Quarter * 4 * 4 // 15360 PPQN

editing.modify(() => {
    vocalRegion.box.position.setValue(bar4Position)
})
```

### Example 3: Copy and Rearrange

```typescript
import { PPQN } from "@opendaw/lib-dsp"

const { Quarter } = PPQN; // Always 960

// Copy a bass line to a different position
const basslineCopy = bassRegion.copyTo({
    position: Quarter * 4 * 16, // Bar 16 = 61440 PPQN
    target: bassTrack.box.regions
})
```

### Example 4: Trim a Guitar Region

```typescript
import { PPQN } from "@opendaw/lib-dsp"

const { Quarter } = PPQN; // Always 960

// Trim 2 beats from the start
const trimAmount = Quarter * 2 // 2 beats = 1920 PPQN

editing.modify(() => {
    guitarRegion.box.position.setValue(guitarRegion.position + trimAmount)
    guitarRegion.box.duration.setValue(guitarRegion.duration - trimAmount)
    guitarRegion.box.loopOffset.setValue(
        (guitarRegion.loopOffset + trimAmount) % guitarRegion.loopDuration
    )
})
```

### Example 5: Adjust Region Gain

```typescript
// Set region gain to -6 dB (gain field is in dB, not a 0-1 range)
editing.modify(() => {
    audioRegion.box.gain.setValue(-6)
})
```

### Example 6: Update Region Info for Waveform Rendering

```typescript
import { RegionEditing, TrackBoxAdapter } from "@opendaw/studio-adapters";
import { UUID } from "@opendaw/lib-std";

interface RegionInfo {
  uuid: string;
  position: number;
  duration: number;
  loopOffset: number;
  loopDuration: number;
  label: string;
}

// Build region info per track using the adapter layer
const updateRegionInfo = (project: Project) => {
  const regionMap = new Map<string, RegionInfo[]>();

  tracks.forEach(track => {
    const trackAdapter = project.boxAdapters.adapterFor(track.trackBox, TrackBoxAdapter);
    const regionList = trackAdapter.regions.adapters.values()
      .filter(r => r.isAudioRegion())
      .map(r => ({
        uuid: UUID.toString(r.uuid),
        position: r.position,
        duration: r.duration,
        loopOffset: r.loopOffset,
        loopDuration: r.loopDuration,
        label: r.label,
      }));
    regionMap.set(track.name, regionList);
  });

  return regionMap;
};

// Use this after editing operations
project.editing.modify(() => {
  RegionEditing.cut(region, cutPosition, true);
});

// Update region info to trigger waveform re-render
const regionInfo = updateRegionInfo(project);
```

---

## Important Notes

### PPQN Units

All positions and durations in OpenDAW are expressed in **PPQN** (Pulses Per Quarter Note) units, not seconds or samples. The standard PPQN value is 960 (available as `PPQN.Quarter`).

**Converting between time units:**
```typescript
import { PPQN } from "@opendaw/lib-dsp"

// Seconds to PPQN
const ppqn = PPQN.secondsToPulses(durationInSeconds, bpm)

// PPQN to seconds
const seconds = PPQN.pulsesToSeconds(ppqn, bpm)
```

### Editing Context

All modifications should be wrapped in `editing.modify(() => {...})` for proper undo/redo support:

```typescript
project.editing.modify(() => {
    // Make all your changes here
    region1.box.position.setValue(newPos1)
    region2.box.position.setValue(newPos2)
})
```

### Loopable Regions

Audio regions support looping with independent `loopOffset` and `loopDuration` parameters. When trimming regions, these must be updated to maintain proper loop behavior.

### Visual Consistency with Timeline-Based Rendering

When implementing waveform visualization:

1. **Use timeline-based positioning** - Calculate canvas positions based on the region's timeline position and duration. This ensures waveforms look identical before and after splitting.

2. **Waveforms should stay in place when splitting** - The visual appearance should not change when a region is split. Both resulting regions should show exactly the same waveforms they had before the split.

3. **Peaks move with regions** - When a region is moved, its waveform peaks should move with it, because `loopOffset` stays constant and tells which audio to play.

### Region Consolidation

When cutting regions, the `consolidate` parameter determines data sharing:
- **`consolidate: false`**: New regions share the same underlying audio data (mirrored)
- **`consolidate: true`**: New region gets an independent copy of the audio data

To manually consolidate a region, use `copyTo` with the `consolidate` flag:
```typescript
editing.modify(() => {
    audioRegion.copyTo({ consolidate: true })
})
```

### Region Transfer (Cross-Track/Cross-Project Copy)

For copying regions between tracks or projects, `@opendaw/studio-adapters` provides `TransferRegions`:

```typescript
import { TransferRegions } from "@opendaw/studio-adapters";

// Copy regions from one track to another
// TransferRegions handles the underlying box graph operations,
// including audio file references and event collections
```

For copying entire mixer channels (with effects, routing, and automation), use `TransferAudioUnits`:

```typescript
import { TransferAudioUnits } from "@opendaw/studio-adapters";

// Copy audio units between projects or duplicate within a project
```

---

## Demo Implementation

For a complete working example of region-aware waveform visualization and track editing, see:

- **Demo:** `src/demos/playback/track-editing-demo.tsx`
- **Waveform Hook:** `src/hooks/useWaveformRendering.ts`
- **TracksContainer:** `src/components/TracksContainer.tsx`
- **Playhead Component:** `src/components/Playhead.tsx`

The demo shows:
- Splitting regions at playhead position
- Moving individual or all regions forward/backward
- Region selection with visual feedback
- Timeline-based waveform rendering with gaps
- Correct peak visualization after splits and moves

---

## Clip Fades

> **Skip if:** you don't need fade-in/fade-out on regions

OpenDAW supports per-region fade-in and fade-out via the `fading` object on `AudioRegionBox`. Fades are applied as gain envelopes during audio processing — they are non-destructive and do not modify the underlying audio data.

### AudioRegionBox Fading Schema

Each `AudioRegionBox` has a `fading` object with four fields:

| Field | Type | Default | Unit | Description |
|-------|------|---------|------|-------------|
| `fading.in` | float32 | 0.0 | PPQN | Fade-in duration |
| `fading.out` | float32 | 0.0 | PPQN | Fade-out duration |
| `fading.inSlope` | float32 | 0.75 | ratio (0-1) | Fade-in curve shape |
| `fading.outSlope` | float32 | 0.25 | ratio (0-1) | Fade-out curve shape |

Source: `AudioRegionBox` from `@opendaw/studio-boxes`

### Setting Fades

```typescript
import { AudioRegionBoxAdapter } from "@opendaw/studio-adapters";

project.editing.modify(() => {
  // Fade durations in PPQN (960 = 1 quarter note at any BPM)
  adapter.fading.inField.setValue(1920);       // 2 beats fade-in
  adapter.fading.outField.setValue(1920);      // 2 beats fade-out

  // Slope = curve height at the fade midpoint (0.5 = exact linear).
  // 0.75 in / 0.25 out is the matched natural ("logarithmic") pair — the SDK default.
  adapter.fading.inSlopeField.setValue(0.75);
  adapter.fading.outSlopeField.setValue(0.25);
});
```

Fades can be set in the same `editing.modify()` transaction as region property changes (position, duration, loopOffset). No separate transaction is needed.

### FadingAdapter Convenience Methods

Beyond raw field access, the `FadingAdapter` on `AudioRegionBoxAdapter` provides convenience methods:

```typescript
const fading = adapter.fading;

// Check if any fades are active (quick guard for rendering)
if (fading.hasFading) {
  // Render fade curves on canvas
}

// Copy all fade settings to another region
fading.copyTo(targetAdapter.box.fading);

// Remove fades: in/out lengths reset to 0; slopes reset to the
// DEFAULTS (inSlope 0.75, outSlope 0.25), not to zero
fading.reset();

// Read-only shorthand for current values
const fadeInPpqn = fading.in;
const fadeOutPpqn = fading.out;
const inCurve = fading.inSlope;
const outCurve = fading.outSlope;
```

Use `.hasFading` as a rendering guard — skip fade curve drawing when false. Use `.copyTo()` for "paste fade settings" across regions. Use `.reset()` for "clear all fades" on selected regions.

### Slope Values and Curve Types

The slope parameter (0.0 to 1.0) is the curve's height at the fade midpoint:

| Slope | Shape | Character | Best For |
|-------|-------|-----------|----------|
| 0.25 | Slow start, most change late | Fade-out gain holds high then drops (perceived midpoint gain = 1 − 0.25 = 0.75) | Fade-outs (SDK default for `outSlope`) |
| 0.50 | Exact linear | Even progression | Neutral, technical fades |
| 0.75 | Fast start, most change early | Fade-in rises quickly then eases | Fade-ins (SDK default for `inSlope`) |

Pair slopes by *direction*, not by a single value: the default pair (`inSlope 0.75` /
`outSlope 0.25`) is the matched "logarithmic" family — both ends hold energy high
through their midpoints, the natural-sounding choice. Its mirror (`inSlope 0.25` /
`outSlope 0.75`) is the "exponential" family: slow swell in, early drop out. A single
slope applied to both directions mixes the two characters.

The three curves drawn at the same length:

<svg viewBox="0 0 400 200" xmlns="http://www.w3.org/2000/svg" style="max-width:520px;display:block">
  <rect x="40" y="20" width="240" height="160" fill="none" stroke="#aaa" stroke-width="1"/>
  <text x="160" y="195" text-anchor="middle" font-size="11" fill="#666">time →</text>
  <text x="32" y="100" text-anchor="end" font-size="11" fill="#666" transform="rotate(-90 32 100)">gain →</text>
  <line x1="40" y1="180" x2="280" y2="20" stroke="#4a6fa5" stroke-width="2" stroke-dasharray="0"/>
  <path d="M 40 180 L 64 175 L 88 169 L 112 161 L 136 152 L 160 140 L 184 125 L 208 107 L 232 84 L 256 55 L 280 20" fill="none" stroke="#c25555" stroke-width="2"/>
  <path d="M 40 180 L 64 145 L 88 116 L 112 93 L 136 75 L 160 60 L 184 48 L 208 39 L 232 31 L 256 25 L 280 20" fill="none" stroke="#5a9a5a" stroke-width="2"/>
  <g font-size="11">
    <rect x="295" y="34" width="14" height="2" fill="#c25555"/>
    <text x="313" y="38" fill="#333">slope 0.25</text>
    <rect x="295" y="94" width="14" height="2" fill="#4a6fa5"/>
    <text x="313" y="98" fill="#333">slope 0.50</text>
    <rect x="295" y="154" width="14" height="2" fill="#5a9a5a"/>
    <text x="313" y="158" fill="#333">slope 0.75</text>
  </g>
</svg>

For fade-outs the SDK flips the curve *vertically*: out-gain = `1 − normalizedAt(progress, outSlope)` (`fading.ts`). That is why `inSlope = 0.75` and `outSlope = 0.25` produce the symmetric "fade up gently, hold, fade down gently" envelope — both ends share the same midpoint-gain character — which is the SDK's default and matches what most editors expect.

#### Curve Formula

The curve is computed by `Curve.normalizedAt()`:

```typescript
function normalizedAt(x: number, slope: number): number {
  if (slope ≈ 0.5) return x; // Linear shortcut
  const p = clamp(slope, EPSILON, 1 - EPSILON);
  return (p² / (1 - 2p)) * (((1 - p) / p)^(2x) - 1);
}
```

This produces monotonic curves only. S-curves are not possible with a single slope parameter.

### How Fades Work Internally

#### Processing Pipeline

1. **FadingAdapter** (`@opendaw/studio-adapters`)
   - Wraps the `fading` box fields and implements `FadingEnvelope.Config`
   - Provides `inField`, `outField`, `inSlopeField`, `outSlopeField` accessors

2. **FadingEnvelope.fillGainBuffer** (`@opendaw/lib-dsp`)
   - Reference implementation of the fade envelope; the engine's Tape device evaluates the same curve during rendering
   - Fills a gain buffer that is multiplied with the audio output
   - Computes position relative to region start: `startPpqn = cycle.resultStart - regionPosition`

3. **The engine's Tape device** (internal — the WASM engine in `@opendaw/studio-core-wasm`)
   - Checks `hasFading` flag on the region
   - Evaluates the same envelope to get per-sample gain values
   - Multiplies audio output by the gain buffer

#### The Gain Buffer Algorithm

```
fillGainBuffer(buffer, startPpqn, endPpqn, fadeIn, fadeOut, inSlope, outSlope, regionDuration):
  1. Fill entire buffer with 1.0 (full volume)
  2. If startPpqn >= fadeIn AND endPpqn <= (regionDuration - fadeOut):
     → Early return (entirely between fades, no processing needed)
  3. For fade-in zone (startPpqn < fadeIn):
     → Apply curve: gain = normalizedAt(position / fadeIn, inSlope)
  4. For fade-out zone (endPpqn > regionDuration - fadeOut):
     → Apply curve: gain = 1 - normalizedAt(position / fadeOut, outSlope)
```

### Critical: Fades Are Relative to Region Position

Fades are calculated relative to the **region's position**, not the timeline. This has important implications:

```
startPpqn = cycle.resultStart - regionPosition
```

If a region spans the full audio file (e.g., position=0, duration=450000 PPQN for a 4-minute file) but playback starts at bar 18 (PPQN 65280), then:

- `startPpqn = 65280 - 0 = 65280`
- With a 2-beat fade-in (`fadeIn = 1920`): `65280 >= 1920` triggers the early-return
- **Result: gain stays at 1.0, fades are never audible**

#### Solution: Trim Regions to Short Clips

To make fades audible on a specific section of audio, trim the region:

```typescript
const clipStartPPQN = PPQN.Bar * 17;  // Bar 18 (0-indexed)
const clipDurationPPQN = PPQN.Bar * 4; // 4 bars

project.editing.modify(() => {
  adapter.box.position.setValue(clipStartPPQN);      // Timeline position
  adapter.box.duration.setValue(clipDurationPPQN);    // Clip length
  adapter.box.loopOffset.setValue(clipStartPPQN);     // Read audio from bar 18
  // loopDuration can stay at full audio length — duration limits playback

  // Now fades work: startPpqn = 65280 - 65280 = 0, which IS in the fade zone
  adapter.fading.inField.setValue(1920);   // 2 beats
  adapter.fading.outField.setValue(1920);  // 2 beats
  adapter.fading.inSlopeField.setValue(0.5);
  adapter.fading.outSlopeField.setValue(0.5);
});
```

### Region Sorting When Positions Match

When multiple regions share the same timeline position (e.g., same clip trimmed for different fade types), sorting by position is non-deterministic. Use labels for stable ordering:

```typescript
// Set labels during creation
adapter.box.label.setValue("Logarithmic");

// Sort by label
const fadeTypeIndex = (label: string) =>
  FADE_TYPES.findIndex(ft => label.startsWith(ft.name));

regionAdapters.sort((a, b) =>
  fadeTypeIndex(a.box.label.getValue()) - fadeTypeIndex(b.box.label.getValue())
);
```

**Demo:** See `src/demos/playback/clip-fades-demo.tsx` for a complete working example that:

- Loads three copies of the same audio file
- Trims them to 4-bar clips at bar 18
- Applies different fade curves (logarithmic, linear, exponential) to each
- Lets users play individual tracks to compare fade characteristics
- Visualizes the fade curves on canvas elements

---

## Advanced: Track Automation

> **Skip if:** you don't need volume/pan/effect parameter automation

Track automation allows you to automate any parameter on an AudioUnit (volume, panning) or effect device (reverb wet, delay feedback, etc.) over time using automation lanes with interpolated events.

### Core Concepts

#### Automation Tracks

An automation track is a `TrackBox` that targets a specific parameter field on an AudioUnit. The track contains `ValueRegionBox` regions, which hold `ValueEventCollectionBox` collections of automation events.

```
AudioUnitBox
└── tracks (TrackCollection)
    └── TrackBox (type: Value)
        └── target → parameter field (e.g., audioUnitBox.volume)
        └── regions
            └── ValueRegionBox
                └── ValueEventCollectionBox
                    └── ValueEventBox (position, value, interpolation)
```

#### Automatable Parameters

Any `Float32Field<Pointers.Automation>` is automatable:

- **AudioUnitBox**: `volume`, `panning`
- **Reverb** (`box.name === "ReverbDeviceBox"`): `decay`, `preDelay`, `damp`, `filter`, `wet`, `dry`
- **Compressor** (`"CompressorDeviceBox"`): `threshold`, `ratio`, `attack`, `release`, `makeup`, among others
- **Delay** (`"DelayDeviceBox"`): all parameters
- Every other stock device follows the same pattern: a stock device is a plugin, its box a schema box whose fields are
  named in the device's `schema.json`, and its automatable parameters are the adapter's
  `SchemaParameters.knob(adapter.parameters, "<field name>")` / `.toggle(...)`

#### Value Mapping: Same UnitValue, Different dB Ranges

Automation events use **unitValue** (0.0–1.0) for all parameters. The `AutomatableParameterFieldAdapter.valueAt()` method applies the parameter's `ValueMapping` to convert the unitValue to the actual dB or parameter value before it reaches the processor. The processor never sees unitValues — it receives the mapped value (e.g., dB).

| Parameter | ValueMapping | unitValue 0.0 | unitValue 0.5 | unitValue 1.0 |
|-----------|-------------|---------------|---------------|---------------|
| Track volume | `decibel(-96, -9, +6)` | -inf | -9 dB | +6 dB |
| Reverb wet/dry | `DefaultDecibel = decibel(-72, -12, 0)` | -inf | -12 dB | 0 dB |
| Synth osc volume | `DefaultDecibel` | -inf | -12 dB | 0 dB |
| Stereo Tool volume | `decibel(-72, 0, +12)` | -inf | 0 dB | +12 dB |

The `Decibel` class formula (`value-mapping.js`): when `x <= 0.0` returns `-Infinity`; when `x >= 1.0` returns `max`; otherwise uses a Möbius transform `a - b/(x + c)` where coefficients are derived from `(min, mid, max)`.

**Key takeaway:** unitValue `0.5` on track volume = -9 dB, but unitValue `0.5` on reverb wet = -12 dB. The same automation curve produces different sonic results on different parameters.

#### How ValueMapping Affects Interpolation

Interpolation (`None`, `Linear`, `Curve`) controls how **unitValue** changes over time between two automation events. The `ValueMapping` then converts each interpolated unitValue to the actual parameter value (dB, Hz, etc.) before it reaches the processor.

This means `Interpolation.Linear` produces a **linear ramp in unitValue space**, but the resulting amplitude is shaped by the mapping curve:

```
Interpolation pipeline:
  event A (unitValue) → interpolate → event B (unitValue)
                            ↓
                    intermediate unitValue
                            ↓
                    ValueMapping.y(unitValue) → dB
                            ↓
                    Math.pow(10, dB / 20) → linear amplitude
```

For track volume with `decibel(-96, -9, +6)`:
- `Interpolation.Linear` from silent (0.0) to 0dB (0.734) ramps unitValue linearly, but the dB curve makes the amplitude ramp logarithmic — it accelerates through the quiet range and decelerates near unity. This naturally produces a smoother-sounding fade than a raw linear amplitude ramp.
- `Interpolation.None` (step) jumps instantly — no interpolation, the mapping is irrelevant.
- `Interpolation.Curve(slope)` applies the Möbius-Ease curve to unitValue first, then the dB mapping on top. The two curves compound.

**Practical consequence for crossfades:** A volume automation crossfade using `Interpolation.Linear` behaves differently from a raw linear amplitude crossfade (like the SDK's built-in voice crossfade) because the dB mapping reshapes the amplitude curve. Whether this is intentional or a side effect of the architecture is unclear — the interpolation was likely designed to work in unitValue space for UI consistency (linear knob/slider movement), and the dB mapping exists to make controls feel musically responsive.

#### Converting Between dB and UnitValue

Each `ValueMapping` provides bidirectional conversion:
- `y(unitValue)` → dB value (what the processor receives)
- `x(dbValue)` → unitValue (what automation events store)

Use the static `VolumeMapper` on `AudioUnitBoxAdapter` to convert:

```typescript
import { AudioUnitBoxAdapter } from "@opendaw/studio-adapters";

// unitValue for 0 dB (unity gain) on track volume
const unity = AudioUnitBoxAdapter.VolumeMapper.x(0);  // ≈ 0.734

// What dB does unitValue 0.5 map to?
const db = AudioUnitBoxAdapter.VolumeMapper.y(0.5);   // -9 dB
```

For other parameters, create the mapping directly:

```typescript
import { ValueMapping } from "@opendaw/lib-std";

const reverbWetMapping = ValueMapping.DefaultDecibel;  // decibel(-72, -12, 0)
const wetUnity = reverbWetMapping.x(0);                // unitValue for 0 dB wet
```

This is useful for setting automation events at musically meaningful levels (e.g., fade to 0 dB instead of the mapping's maximum).

### Creating Automation Tracks

```typescript
import { TrackBox, ValueRegionBox } from "@opendaw/studio-boxes";
import { AudioUnitBoxAdapter, ValueRegionBoxAdapter } from "@opendaw/studio-adapters";
import { Interpolation } from "@opendaw/lib-dsp";
import type { ppqn } from "@opendaw/lib-dsp";

// Step 1: Create the automation track (separate transaction from instrument creation).
// The target is a Field<Pointers.Automation>: pass the parameter adapter's `.field`
// (the raw audioUnitBox.volume is rejected by the type checker).
const volume = project.boxAdapters
  .adapterFor(audioUnitBox, AudioUnitBoxAdapter).namedParameter.volume;
let trackBox: TrackBox;
project.editing.modify(() => {
  trackBox = project.api.createAutomationTrack(audioUnitBox, volume.field);
});

// Step 2: Create the region. createTrackRegion resolves overlaps against
// existing regions (the default behaviour clips: fully-covered regions are
// deleted, partially-covered ones trimmed) and seeds the new value region with
// one inherited node at region-local position 0 — the preceding region's
// outgoing value, else the following region's incoming value, else the
// parameter's current dial value. The seed's interpolation matches the
// parameter: linear for float parameters, step (none) for bool/int parameters.
const createdOpt = project.editing
  .modify(() => project.api.createTrackRegion(trackBox, startPosition, duration))
  .unwrap(); // Option<AnyRegionBox> — None for a non-positive duration or unsupported track type
if (createdOpt.isEmpty()) throw new Error("createTrackRegion failed");
const regionBox = createdOpt.unwrap() as ValueRegionBox;

// Step 3: Populate events in a SEPARATE commit. The seed node must be cleared
// before writing your own position-0 event (two events at the same
// (position, index) panic), and the clearing cannot happen in the creating
// transaction — the adapter's event collection does not see the seed box until
// that transaction commits, so an in-transaction clear silently misses it.
// editing.append() commits separately but folds into the previous
// transaction's undo entry, so one editing.undo() still reverts both steps.
project.editing.append(() => {
  const adapter = project.boxAdapters.adapterFor(regionBox, ValueRegionBoxAdapter);
  const collection = adapter.optCollection.unwrap();
  collection.events.asArray().forEach(event => event.box.delete());

  collection.createEvent({
    position: 0 as ppqn,       // region-local position
    index: 0,                  // ordering tiebreaker for events at the same position
    value: 0.0,                // unitValue 0..1
    interpolation: Interpolation.Linear,
  });

  collection.createEvent({
    position: duration as ppqn,
    index: 0,
    value: 1.0,
    interpolation: Interpolation.None,
  });
});
```

### Event Index (Ordering Tiebreaker)

The `index` field on automation events is an integer used to order events that share the same PPQN position. The SDK sorts events by `(position, index)`:

```typescript
ValueEvent.Comparator = (a, b) => {
  const positionDiff = a.position - b.position;
  if (positionDiff !== 0) return positionDiff;
  return a.index - b.index; // tiebreaker
};
```

This is useful for step changes where you need two values at the same moment (e.g., jump from 0.8 to 0.2 at bar 4 — event at index 0 with value 0.8, event at index 1 with value 0.2). For most automation, use `index: 0`.

### Critical: Event Positions Are Region-Local

**Automation event positions are relative to the region, NOT absolute timeline positions.**

`ValueRegionBoxAdapter.valueAt()` calls `LoopableRegion.globalToLocal()` before looking up events:

```
globalToLocal(region, ppqn) = mod(ppqn - region.position + region.loopOffset, region.loopDuration)
```

If a region is at position 61440 (bar 17) with `loopOffset=0` and `loopDuration=30720`:
- Engine at position 61440 → local position 0 (start of events)
- Engine at position 76800 → local position 15360 (mid-region)
- Engine at position 92160 → local position 30720 (end of events)

**Events at absolute positions (e.g., 61440) would be interpreted as 61440 PPQN into a 30720-length region — past the end, so automation never triggers.**

### Interpolation Types

Three interpolation modes are available, imported from `@opendaw/lib-dsp`:

```typescript
import { Interpolation } from "@opendaw/lib-dsp";

Interpolation.None           // Step/hold: value stays constant until next event
Interpolation.Linear         // Linear ramp between events
Interpolation.Curve(slope)   // Möbius-Ease curve (slope: 0.0–1.0)
```

#### Möbius-Ease Curve (Curve.normalizedAt)

The curve interpolation uses an exponential formula from `@opendaw/lib-std`:

```typescript
import { Curve } from "@opendaw/lib-std";

// Curve.normalizedAt(x, slope) where x is 0..1 normalized position
// slope < 0.5 → flat start, steep end (exponential feel)
// slope = 0.5 → linear (equivalent to Interpolation.Linear)
// slope > 0.5 → steep start, flat end (logarithmic feel)
```

The actual formula:
```
normalizedAt(x, slope) = (p²) / (1 - 2p) × (((1-p)/p)^(2x) - 1)
```
where `p = clamp(slope, ε, 1-ε)`.

Reference: http://werner.yellowcouch.org/Papers/fastenv12/index.html

**This is NOT a quadratic bezier.** When rendering curves on a canvas, import and use `Curve.normalizedAt` directly to match the engine's computation:

```typescript
import { Curve } from "@opendaw/lib-std";

// Sample the curve for canvas rendering
const segments = 40;
for (let s = 1; s <= segments; s++) {
  const t = s / segments;
  const normalized = Curve.normalizedAt(t, slope);
  const value = startValue + normalized * (endValue - startValue);
  ctx.lineTo(x, toY(value));
}
```

#### Common Curve Shapes

| Slope | Shape | Use Case |
|-------|-------|----------|
| 0.25 | Flat start, steep end (exponential feel) | Fade in from silence |
| 0.50 | Linear (becomes `Interpolation.Linear`) | Even ramps |
| 0.75 | Steep start, flat end (logarithmic feel) | Fade out, natural decay |

For a **round swell** (smooth hill shape):
- Rise: `Curve(0.75)` — steep start, decelerates toward peak
- Fall: `Curve(0.25)` — slow departure from peak, accelerates drop

### Clearing and Replacing Automation Events

To switch presets or clear automation, delete existing regions and create new ones:

```typescript
import { ValueRegionBox } from "@opendaw/studio-boxes";
import { ValueRegionBoxAdapter } from "@opendaw/studio-adapters";

function clearAutomation(project: Project, trackBox: TrackBox): void {
  const boxes = project.boxGraph.boxes();
  const existingRegions = boxes.filter(
    (box: any) =>
      box instanceof ValueRegionBox &&
      box.regions.targetVertex.nonEmpty() &&
      box.regions.targetVertex.unwrap().box === trackBox
  );

  project.editing.modify(() => {
    for (const region of existingRegions) {
      const adapter = project.boxAdapters.adapterFor(region, ValueRegionBoxAdapter);
      const collectionOpt = adapter.optCollection;
      if (collectionOpt.nonEmpty()) {
        collectionOpt.unwrap().events.asArray().forEach((evt: any) => evt.box.delete());
      }
      region.delete();
    }
  });
}
```

### Effect Parameter Automation

To automate an effect parameter, first insert the effect, then create an automation track targeting the parameter:

```typescript
import { EffectFactories } from "@opendaw/studio-core";
import { AudioUnitBoxAdapter, PluginAudioEffectAdapter, SchemaParameters } from "@opendaw/studio-adapters";

// Resolve the chain field via the adapter layer (DeviceHost chain getters are
// Option-wrapped; an audio unit always hosts an audio chain, so unwrap is safe)
const field = project.boxAdapters
  .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
  .audioEffectsField.unwrap();

// Insert the effect; return the box from the transaction instead of assigning it inside
const reverbBox = project.editing
  .modify(() => project.api.insertEffect(field, EffectFactories.Reverb))
  .unwrap("insertEffect");

// Create automation track for the wet parameter (separate transaction)
const wetTrackBox = project.editing.modify(() => {
  // the parameter adapter's .field, typed Field<Pointers.Automation>
  const { parameters } = project.boxAdapters.adapterFor(reverbBox, PluginAudioEffectAdapter);
  const wet = SchemaParameters.knob(parameters, "wet");
  return project.api.createAutomationTrack(audioUnitBox, wet.field);
}).unwrap("createAutomationTrack");
```

**Note:** `EffectBox` is a union type (`EffectDeviceSchemaBox` for every stock effect, plus the device boxes that are
not plugins: Werkstatt, Spielwerk, Modular, …), not a wrapper. `insertEffect()` returns the device box directly; tell
stock devices apart by `box.name` (`"ReverbDeviceBox"`). `SchemaParameters.knob` looks a parameter up by its field
name in the device's schema.

### Server Persistence (JSON Data Model)

When saving automation state to a server, capture these fields per automation track:

```json
{
  "automationTrack": {
    "targetParameter": "volume",
    "targetUnitId": "uuid-string",
    "enabled": true,
    "events": [
      {
        "position": 0,
        "value": 0.0,
        "index": 0,
        "interpolation": { "type": "curve", "slope": 0.75 }
      },
      {
        "position": 15360,
        "value": 1.0,
        "index": 0,
        "interpolation": { "type": "none" }
      }
    ]
  }
}
```

Event fields:
- **position** (int32): Region-local position in PPQN
- **value** (float32): Parameter value as unitValue (0.0–1.0)
- **index** (int32): Ordering tiebreaker for events at the same position (usually 0)
- **interpolation**: How to transition from this event to the next

Interpolation types in JSON:
- `{ "type": "none" }` — step/hold
- `{ "type": "linear" }` — linear ramp
- `{ "type": "curve", "slope": 0.25 }` — Möbius-Ease with slope

The SDK's native persistence uses binary serialization (`project.toArrayBuffer()` → `.odaw` format), but the JSON above represents the same data for server-side storage.

### Differences from Tempo Automation

Tempo automation uses a special accessor on the timeline:

```typescript
// Tempo: special timeline accessor, events use absolute positions
project.timelineBoxAdapter.tempoTrackEvents.ifSome(collection => {
  collection.createEvent({ position, index: 0, value: bpm, interpolation });
});

// Track automation: create track + region, events use region-local positions
const trackBox = project.api.createAutomationTrack(audioUnitBox, field);
const regionOpt = project.api.createTrackRegion(trackBox, position, duration);
// ... events at local positions within the region
```

Key differences:
- Tempo events are **absolute** timeline positions; track automation events are **region-local**
- Tempo uses `tempoTrackEvents` accessor; track automation uses `createAutomationTrack` + `createTrackRegion`
- Tempo values are BPM; track automation values are unitValue (0..1)

### Live Automation Recording

The SDK supports recording parameter changes in real-time during playback. When a user interacts with an automatable parameter (e.g., drags a volume fader) while recording, the engine captures those movements as `ValueEventBox` entries inside a `ValueRegionBox` on an automation track.

#### Automation Modes

```typescript
type AutomationMode = "read" | "touch" | "latch"
```

| Mode | Behavior |
|------|----------|
| **Read** | Parameter follows existing automation. User input ignored during recording. |
| **Touch** | User interaction overrides and records. On release, returns to automated value. |
| **Latch** | Like touch, but holds the last value after release instead of returning. |

**Current state:** The mode values have type definitions and storage (`setMode`/`getMode` on `ParameterFieldAdapters`) but `getMode()` is never called — recording always behaves latch-like, with no behavioral distinction between modes yet.

#### How Automation Recording Works

Recording is **latch-based** — there is no touch gate:

1. **Any write opens the take** — while `engine.isRecording` is true, each `setValue()`/`setUnitValue()` call triggers `notifyWrite()`, which `RecordAutomation` captures as events at the current timeline position. A knob drag, a MIDI controller and a checkbox all record alike.
2. **Subsequent writes extend it** — events accumulate on the same automation region.
3. **Only the transport closes it** — stopping the transport (or a loop wrap) finalizes the region (sets duration, adds hold event, runs simplification). The producer of the writes never closes the take itself.
4. **A pause records a hold, then a step** — on a floating parameter, a write that lands more than 100 ms after the previous one with a different value is recorded as two events at the new position: the old value (index 0) and the new value (index 1), so the lane holds the old value up to that point and steps instead of ramping from the last event. Writes within 100 ms of each other, a repeated value and stepped parameters (`Interpolation.None`) record one event per write (a write on the same PPQN tick as the last event updates that event); the 100 ms is wall-clock time between writes.

#### Enabling Automation Recording

Automation recording is controlled by a recording preference (default: `true`):

```typescript
project.engine.preferences.settings.recording.automationEnabled = true;
```

When enabled, the recording session (`project.recordingSession.start()`, which `Recording.start()` and `project.startRecording()` call) subscribes `RecordAutomation` to parameter write events. Every parameter write during recording is captured — there is no per-parameter arming step.

#### Programmatic API

The record cycle can be driven programmatically without UI:

```typescript
// 1. Get the AutomatableParameterFieldAdapter for a parameter
//    (created by device box adapters, e.g., AudioUnitBoxAdapter for .volume)
const adapter: AutomatableParameterFieldAdapter = /* ... */;

// 2. (Optional) Register a lane owner. Without registration, RecordAutomation
//    falls back to the parameter's audio unit via adapter.optTracks().
adapter.registerTracks(audioUnitTracks);

// 3. Start recording (synchronous — returns void, not a Promise)
project.startRecording(false);

// 4. Change the value over time — the first write opens the take
project.editing.modify(() => adapter.setUnitValue(0.3));
// ... time passes (AnimationFrame, setTimeout, etc.) ...
project.editing.modify(() => adapter.setUnitValue(0.7));

// 5. Stop recording — finalizes the automation region
project.engine.stopRecording();
```

#### Post-Recording Simplification

When a take is finalized (transport stop or loop wrap), the engine thins the recorded events with a Ramer-Douglas-Peucker pass (epsilon = 0.01). For the chord between the first and last event it finds the interior point that deviates most from the chord; if that deviation is within epsilon every interior point is dropped, otherwise the range splits at that point and both halves are simplified in turn. Epsilon is therefore a bound on how far the kept polyline sits from the recorded stream. Events whose interpolation is not linear, and events that share a position with a neighbour, are anchored and never dropped. A slow two-bar arc typically survives as a dozen events within a fraction of epsilon of its performed shape. Only parameters with a floating value mapping are simplified.

#### Manual Override During Playback (AutomationSuspension)

Outside of recording, a parameter changed by hand or by MIDI while the transport is playing takes over from its own automation for as long as the transport runs — the manual value is heard at once instead of fighting the curve. Each `Project` starts an `AutomationSuspension` rule that reacts to parameter writes by calling `engine.suspendAutomation(trackUuid)`; the engine drops every suspension on pause, stop and `stopRecording`, so the next play reads the curve again. This is runtime-only — nothing is written to the box graph — and modulation still applies on top of a suspended lane.

#### Loop Recording

During loop recording, `RecordAutomation` handles loop-wrap detection. When the transport wraps past the loop end:
- Active recordings are finalized (duration set to loop boundary)
- New regions are created for the next loop pass
- The simplifier runs on the completed region

#### Key Types and APIs

```typescript
import { AutomationMode } from "@opendaw/studio-adapters";

// ParameterFieldAdapters (on project context)
parameterFieldAdapters.setMode(address, mode)   // Set automation mode (infrastructure only)
parameterFieldAdapters.getMode(address)         // Get automation mode (not yet used by engine)
parameterFieldAdapters.registerTracks(address, tracks)  // Register a ParameterTracks lane owner
parameterFieldAdapters.getTracks(address)       // Option<ParameterTracks>
parameterFieldAdapters.subscribeWrites(observer)        // Observe every parameter write
```

#### Demo

`src/demos/automation/live-automation-recording-demo.tsx` drives the record cycle from real
fader gestures instead of scripted events. Three lanes — an audio unit's `volume` and `panning`
plus a Delay effect's `wet` — start with no automation track at all; the first gesture after
Record creates the value track and region on demand. Hitting Record and dragging a Radix Slider
latches a take exactly as described above (no touch gate, transport stop or loop wrap closes it);
each lane's header shows a live `kept / captured` readout from the finalize-time simplifier — the
Ramer-Douglas-Peucker pass with ε = 0.01 described above — so the effect of that pass is visible
on real input rather than asserted in prose. It runs at every finalize, a loop wrap included, so a looping take visibly
re-thins its curve each pass. With loop recording on, each pass overdubs its own region and the
canvas renders every pass's outline stacked across the window. Recording itself always leaves
`loopOffset` at 0 (`loopDuration` is set to the region's own duration); the non-zero `loopOffset`
the lane renderer has to honour comes from `RegionClipResolver`'s start-trim, when a later pass
grows over an older region and front-trims it. That start-trim is also what makes a hands-off
loop pass overwrite the one before it: latch never lifts off, so the region opened at the wrap
holds the last value and grows with the playhead whether or not anything is played, and the
previous pass's curve is trimmed away behind it.
Moving a fader during plain playback raises an `AutomationSuspension` override badge on that lane
(inferred from `subscribeWrites` plus transport state, since the suspension itself has no public
observable) and the recorded curve dims underneath it. A preset-comparison panel overlays a
dashed ghost curve — the same shapes `track-automation-demo` writes into the box graph
programmatically — purely for drawing, so a performed move can be judged against an authored one.

**Reference:**

- Demo: `src/demos/automation/live-automation-recording-demo.tsx`
- Demo: `src/demos/automation/track-automation-demo.tsx`
- SDK curve algorithm: `@opendaw/lib-std` → `Curve.normalizedAt`
- SDK interpolation: `@opendaw/lib-dsp` → `value.ts` → `interpolate()`
- SDK region mapping: `@opendaw/lib-dsp` → `events.ts` → `LoopableRegion.globalToLocal`
- SDK adapter: `@opendaw/studio-adapters` → `ValueRegionBoxAdapter`, `ValueEventCollectionBoxAdapter`
- SDK automation recording: `@opendaw/studio-core` → `capture/RecordAutomation.ts`
- SDK touch management: `@opendaw/studio-adapters` → `ParameterFieldAdapters.ts`, `AutomatableParameterFieldAdapter.ts`
- Effect parameter docs: `documentation/11-effects.md`

---

## Advanced: Clean Edits & Zero Crossings

> **Skip if:** you don't need to splice audio or manage transitions between regions

### Why Edits Click

A digital audio waveform oscillates above and below zero (silence). A **zero crossing** is where the waveform passes through zero. When you cut audio, the edit point creates a boundary between two regions. If the waveform isn't at or near zero at that boundary, the abrupt amplitude jump produces a click or pop — the speaker cone is forced to jump instantaneously.

The severity depends on the audio content at the boundary:
- **Loud and sustained** (vocals, pads, strings) — clearly audible pop
- **Percussive or sparse** (drums, staccato notes, silence) — often masked naturally
- **Near a zero crossing** — minimal or no pop

### How DAWs Handle This

Professional DAWs use two complementary techniques:

1. **Snap to zero crossing** — the edit tool automatically finds the nearest zero crossing to the user's click position, so the cut lands where the waveform is already at zero
2. **Short crossfade** — a brief (~10-20ms) overlap crossfade smooths out any remaining discontinuity at the edit point

The SDK's engine provides the second mechanism automatically: every region plays
fully to its end, then fades out over ~20 ms by *continuing to read its source past
the region end* (each play mode continues in its own way — native and varispeed keep
reading at the current rate, time-stretch rings its granular voices out, Signalsmith
continues the spectral stream with frozen parameters), and every region that starts
partway into its source fades in over the same window. At a cut, the outgoing half's
read-past-the-end tail overlaps the incoming half's fade-in over the *same source
frames*, so the two linear ramps sum back to the original signal — a transparent
self-crossfade (the equal complementary linear windows are what make the sum exact;
the `shared-source-double-process` regression page confirms no sample-step
discontinuity at touching seams). Cross-file
splices get a genuine ~20 ms crossfade instead of a step. Transport stop seeds the
same release for every live voice, so pausing rings out cleanly instead of
hard-cutting. A position jump (a seek, a loop wrap, a marker jump) crossfades a plain,
pitch-shifted or Signalsmith-stretched region over 5 ms: what was sounding at the old
position fades out while the region at the new position fades in, unless the new position
is that region's own start: then it starts as it always does (hard when it plays its file from
the first frame, otherwise with the engine's 20 ms boundary declick). Measured on synthetic loops: the step
a cut makes is gone; when what follows the loop end differs from the loop start, the level
dips by about 3 dB for those 5 ms, and a hit sitting on the loop start comes out about 3 dB
softer and 1 ms later on every repeat (when the bar after the loop end starts with the same
hit, the two fades sum back to the whole hit). A granular time-stretched region is
reset at a jump instead (no fade-in), and one the jump leaves rings out over the 20 ms voice
fade. Zero-crossing snapping is not provided — and is no longer needed for
click-free cuts.

### Non-Overlapping Fades Make It Worse

Adding a fade-out and fade-in without overlap creates a V-shaped volume dip at the splice point. The signal ramps to near-zero and back, which is heard as a pop. For same-file consecutive regions where the audio samples are already continuous, no fade is needed — adding fades makes it worse. Fades only help when splicing *different* audio content where the waveforms are discontinuous.

### Volume Automation Crossfades

The engine's automatic ~20 ms edit-point crossfade makes plain region splits
click-free, but it is a fixed-length declick, not a musical crossfade. For
*authorable* transitions between different audio sections (e.g., take comping with
crossfades longer than 20 ms), use multiple tracks with volume automation instead of
splitting regions:

1. Each section is a separate instrument track with its own audio region
2. Each track has a volume automation track targeting `audioUnitBox.volume`
3. At boundaries, the outgoing track's volume ramps to -inf while the incoming track ramps to 0dB
4. `Interpolation.Curve(0.25)` for fade-out, `Interpolation.Curve(0.75)` for fade-in produces a smooth sigmoid crossfade
5. All tracks play continuously — no region splitting needed

For splice-based comping with the engine's automatic seam crossfades, see the
[Quick Swipe Comping demo](https://opendaw-test.pages.dev/swipe-comping-demo.html).

### SDK Notes

#### Voice Fade Behavior

The engine's Tape device creates a separate voice per region. A voice plays its
region fully to the end, then renders a ~20 ms *release tail* that keeps reading the
source past the region boundary while ramping to zero; a voice whose region starts
partway into its source (non-zero `loopOffset` or waveform offset) fades in over the
same window. The release also runs on transport stop, seeded from each live voice's
last state. These fades are linear, equal-length, and not configurable.

#### Automation Events at Same Position

The SDK uses `(position, index)` as a composite key for automation events. Two events at the same PPQN with the same `index` cause a panic. When building crossfade automation, assign incrementing `index` values per position.

---

## References

- [Timing & Tempo](./02-timing-and-tempo.md)
- [Box System & Reactivity](./04-box-system-and-reactivity.md)
- [Timeline & Rendering](./06-timeline-and-rendering.md)
- [Effects](./11-effects.md)
