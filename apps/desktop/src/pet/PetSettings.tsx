import { RotateCcw } from "lucide-react";
import { useRef, useState } from "react";
import { SettingRow } from "../app/appearance/AppearanceSettings";
import { Button } from "../ui/Button";
import { resetPetPlace } from "./PetBridge";
import { COLORS, NAME_MAX, SCALE, type PetMode } from "./config";
import { LiquidPet, type LiquidPetHandle } from "./LiquidPet";
import type { Mood } from "./mood";
import { resetPet, updatePet, usePet } from "./store";

const LOOKS: { mood: Mood; label: string }[] = [
  { mood: "rest", label: "Resting" },
  { mood: "alert", label: "Needs you" },
  { mood: "working", label: "Agents working" },
  { mood: "happy", label: "Happy" },
  { mood: "love", label: "In love" },
  { mood: "sleepy", label: "Sleepy" },
];

const MODES: { id: PetMode; label: string }[] = [
  { id: "pet", label: "On" },
  { id: "off", label: "Off" },
];

/**
 * The companion's settings: whether it is on the screen, its name, its colour and its size. The
 * preview is alive: it follows the pointer, and pressing it does what pressing it does for real.
 */
export function PetSettings() {
  const pet = usePet();
  const [mood, setMood] = useState<Mood>("rest");
  const body = useRef<LiquidPetHandle>(null);
  const look = useRef({ x: 0, y: 0 });
  const stage = useRef<HTMLDivElement>(null);

  function follow(event: React.PointerEvent<HTMLDivElement>) {
    const box = stage.current?.getBoundingClientRect();
    if (!box) return;
    const dx = event.clientX - (box.left + box.width / 2);
    const dy = event.clientY - (box.top + box.height / 2);
    look.current = { x: Math.max(-1, Math.min(1, dx / 220)), y: -Math.max(-1, Math.min(1, dy / 220)) };
    body.current?.wake();
  }

  return (
    <div>
      <p className="mb-5 text-small leading-5 text-cg-muted-strong">
        A small liquid companion that floats above everything on your screen, other programs included. It stays quiet until an agent is waiting for you (a question, or a permission to give): then it says what, one request after another, and each is told once you press it. Drag it anywhere, press it to poke it, right-click it for its menu. Type <code>/pet</code> in a chat to show or hide it.
      </p>
      <div className="mb-5 flex items-center gap-5 rounded-cg-lg border border-cg-line bg-cg-tint p-4" ref={stage} onPointerMove={follow}>
        <div className="grid h-[170px] w-[170px] flex-none cursor-pointer place-items-center" onPointerDown={() => body.current?.press(true)} onPointerUp={() => { body.current?.press(false); body.current?.poke(); }} onPointerLeave={() => body.current?.press(false)}>
          <LiquidPet color={pet.color} label={`${pet.name}, the companion`} look={look} mood={mood} ref={body} size={150} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <p className="text-small font-semibold text-cg-muted-strong">Preview</p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Preview a mood">
            {LOOKS.map((look) => (
              <Button key={look.mood} aria-pressed={mood === look.mood} size="sm" variant="quiet" onClick={() => setMood(look.mood)}>
                {look.label}
              </Button>
            ))}
          </div>
          <p className="text-small text-cg-muted">Its eyes follow your pointer. Press it a few times and see. With reduced motion on in your system it stays still.</p>
        </div>
      </div>

      <SettingRow hint="On puts it on your screen, above every window." title="Show">
        <div className="flex gap-1.5" role="radiogroup" aria-label="Show the companion">
          {MODES.map((mode) => (
            <Button key={mode.id} aria-checked={pet.mode === mode.id} role="radio" size="sm" variant={pet.mode === mode.id ? "secondary" : "quiet"} onClick={() => updatePet({ mode: mode.id })}>
              {mode.label}
            </Button>
          ))}
        </div>
      </SettingRow>

      <SettingRow hint="It is the name on what it tells you, and for screen readers." title="Name">
        <input
          aria-label="Name"
          className="h-8 w-44 rounded-cg-md border border-cg-control bg-cg-panel px-2.5 text-ui text-cg-ink"
          maxLength={NAME_MAX}
          value={pet.name}
          onBlur={(event) => updatePet({ name: event.target.value.trim() || "Ata" })}
          onChange={(event) => updatePet({ name: event.target.value })}
        />
      </SettingRow>

      <SettingRow hint="The colour of its liquid. It turns amber when something waits for you." title="Colour">
        <div className="flex flex-wrap items-center justify-end gap-1.5" role="group" aria-label="Colour">
          {COLORS.map((color) => (
            <button
              key={color}
              aria-label={`Colour ${color}`}
              aria-pressed={pet.color === color}
              className={`h-6 w-6 rounded-full border ${pet.color === color ? "ring-2 ring-cg-ink ring-offset-2 ring-offset-cg-panel" : "border-cg-line-strong"}`}
              style={{ background: color }}
              type="button"
              onClick={() => updatePet({ color })}
            />
          ))}
          <input
            aria-label="Another colour"
            className="h-6 w-8 cursor-pointer rounded-cg-sm border border-cg-line-strong bg-transparent p-0"
            type="color"
            value={pet.color}
            onChange={(event) => updatePet({ color: event.target.value.toLowerCase() })}
          />
        </div>
      </SettingRow>

      <SettingRow hint="How large it is on the screen." title="Size">
        <input
          aria-label="Size"
          aria-valuetext={`${Math.round(pet.scale * 100)} percent`}
          className="h-1.5 w-40 cursor-pointer accent-[var(--cg-ink)]"
          max={SCALE.max}
          min={SCALE.min}
          step={SCALE.step}
          type="range"
          value={pet.scale}
          onChange={(event) => updatePet({ scale: Math.round(Number(event.target.value) * 10) / 10 })}
        />
        <span className="w-10 text-right text-small text-cg-muted-strong tabular-nums">{Math.round(pet.scale * 100)}%</span>
      </SettingRow>

      <SettingRow hint="Put it back in the corner of the screen where it starts." title="Position">
        <Button size="sm" variant="quiet" onClick={() => resetPetPlace()}>
          <RotateCcw aria-hidden="true" size={13} />
          Back to its corner
        </Button>
      </SettingRow>

      <SettingRow hint="Its colour, name and size go back to how it starts. Whether it is shown stays as it is." title="Start over">
        <Button size="sm" variant="quiet" onClick={() => resetPet()}>
          <RotateCcw aria-hidden="true" size={13} />
          Reset
        </Button>
      </SettingRow>
    </div>
  );
}
