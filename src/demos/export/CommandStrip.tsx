import type { AudioBounce } from "@opendaw/studio-core";
import { Button, DropdownMenu, Flex } from "@radix-ui/themes";
import { ChevronDownIcon } from "@radix-ui/react-icons";

export const COMMAND_STRIP_STYLES = `
.fb-strip { display: grid; grid-template-columns: 1fr 1fr; gap: 1px; background: var(--mc-line);
  border: 1px solid var(--mc-line); border-radius: 4px 4px 0 0; overflow: hidden; }
@media (max-width: 880px) { .fb-strip { grid-template-columns: 1fr; } }
.fb-half { background: var(--mc-panel); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
.fb-half-head { font-family: var(--mc-mono); font-size: 11px; font-weight: 600; letter-spacing: 0.18em;
  text-transform: uppercase; color: var(--mc-text); display: flex; align-items: center; gap: 8px; }
.fb-half-text { font-size: 13px; line-height: 1.5; color: var(--mc-muted); margin: 0; max-width: 62ch; }
.fb-chip { width: 10px; height: 10px; border-radius: 2px; flex: none; }
.fb-chip[data-side="freeze"] { background: var(--mc-cyan); }
.fb-chip[data-side="bounce"] { background: var(--mc-green); }
.fb-options { font-family: var(--mc-mono); font-size: 12px; }
`;

export const BOUNCE_TAPS: readonly AudioBounce.Tap[] = ["pre-fx", "pre-fader", "post-fader"];

interface CommandStripProps {
  readonly busy: boolean;
  readonly frozen: boolean;
  readonly freezeUnitExists: boolean;
  readonly onFreezeToggle: () => void;
  readonly canBounce: boolean;
  readonly onBounce: () => void;
  readonly options: AudioBounce.Options;
  readonly onOptionsChange: (options: AudioBounce.Options) => void;
}

/** One half per method, lined up with its track: what it does, and its one button. */
export function CommandStrip(props: CommandStripProps) {
  const { busy, frozen, freezeUnitExists, onFreezeToggle, canBounce, onBounce, options, onOptionsChange } = props;
  return (
    <div className="fb-strip" role="group" aria-label="Freeze and Bounce">
      <div className="fb-half">
        <div className="fb-half-head"><span className="fb-chip" data-side="freeze" aria-hidden />Freeze · Synth A</div>
        <p className="fb-half-text">
          The engine plays a rendered copy of the whole unit, synth and reverb, in place of its chain. The project is
          untouched: no new track, no muted region.
        </p>
        <Flex gap="2" align="center">
          <Button data-testid="freeze-toggle" onClick={onFreezeToggle} disabled={busy || !freezeUnitExists}>
            {frozen ? "Unfreeze" : "Freeze"}
          </Button>
        </Flex>
      </div>
      <div className="fb-half">
        <div className="fb-half-head"><span className="fb-chip" data-side="bounce" aria-hidden />Bounce · Synth B</div>
        <p className="fb-half-text">
          A new Tape track gets the audio and the source region is muted. The source stays in the project until you remove it:
          its synth and reverb are still in the project and play again the moment the region is unmuted.
        </p>
        <Flex gap="2" align="center" wrap="wrap">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger disabled={busy}>
              <Button variant="soft" color="gray" className="fb-options" aria-label="Bounce options">
                {options.tap}{options.tail ? " · tail" : ""} <ChevronDownIcon />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content>
              <DropdownMenu.Label>Tap</DropdownMenu.Label>
              <DropdownMenu.RadioGroup value={options.tap}
                onValueChange={(tap) => onOptionsChange({ ...options, tap: tap as AudioBounce.Tap })}>
                {BOUNCE_TAPS.map((tap) => <DropdownMenu.RadioItem key={tap} value={tap}>{tap}</DropdownMenu.RadioItem>)}
              </DropdownMenu.RadioGroup>
              <DropdownMenu.Separator />
              <DropdownMenu.CheckboxItem checked={options.tail}
                onCheckedChange={(tail) => onOptionsChange({ ...options, tail: tail === true })}>
                Tail (render past the region until the reverb dies)
              </DropdownMenu.CheckboxItem>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
          <Button data-testid="bounce" onClick={onBounce} disabled={busy || !canBounce}>Bounce</Button>
        </Flex>
      </div>
    </div>
  );
}
