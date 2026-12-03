import { RotateCcw } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactNode } from "react";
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

function Control({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-small font-medium text-cg-muted-strong">{title}</legend>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </fieldset>
  );
}

export function PetSettings() {
  const pet = usePet();
  const [mood, setMood] = useState<Mood>("rest");
  const body = useRef<LiquidPetHandle>(null);
  const look = useRef({ x: 0, y: 0 });
  const stage = useRef<HTMLButtonElement>(null);

  const grip = useRef<{ startX: number; startY: number; x: number; y: number; moved: boolean } | null>(null);
  const skipClick = useRef(false);

  function grab(event: React.PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    grip.current = { startX: event.clientX, startY: event.clientY, x: 0, y: 0, moved: false };
    skipClick.current = false;
    body.current?.press(true);
  }

  function release() {
    if (grip.current) skipClick.current = grip.current.moved;
    grip.current = null;
    stage.current?.style.removeProperty("translate");
    body.current?.press(false);
  }

  function follow(event: React.PointerEvent<HTMLDivElement>) {
    const box = stage.current?.getBoundingClientRect();
    if (!box) return;
    const held = grip.current;
    if (held && stage.current) {
      const area = event.currentTarget.getBoundingClientRect();
      const limitX = Math.max(0, (area.width - box.width) / 2);
      const limitY = Math.max(0, (area.height - box.height) / 2 - 12);
      const x = Math.max(-limitX, Math.min(limitX, event.clientX - held.startX));
      const y = Math.max(-limitY, Math.min(limitY, event.clientY - held.startY));
      if (held.moved || Math.hypot(x, y) >= 4) {
        held.moved = true;
        body.current?.drag(x - held.x, y - held.y);
        stage.current.style.translate = `${x}px ${y}px`;
        held.x = x;
        held.y = y;
      }
    }
    const dx = event.clientX - (box.left + box.width / 2);
    const dy = event.clientY - (box.top + box.height / 2);
    look.current = { x: Math.max(-1, Math.min(1, dx / 220)), y: -Math.max(-1, Math.min(1, dy / 220)) };
    body.current?.wake();
  }

  return (
    <div>
      <section className="overflow-hidden rounded-cg-lg border border-cg-line" aria-label="Companion preview">
        <div className="manta-water relative grid h-64 place-items-center" onPointerMove={follow} onPointerLeave={() => { look.current = { x: 0, y: 0 }; }}>
          <div className="pointer-events-none absolute left-5 top-4">
            <p className="text-xs text-[#cededc]">Desktop companion</p>
            <p className="break-all text-2xl font-semibold tracking-tight text-white">{pet.name}</p>
          </div>
          <button ref={stage} type="button" aria-label={`Pet ${pet.name}`} className="manta-preview-body mt-6 touch-none cursor-grab active:cursor-grabbing rounded-full focus-visible:outline-white"
            onPointerCancel={release} onLostPointerCapture={release} onClick={(event) => { if (!skipClick.current || event.detail === 0) body.current?.poke(); }}
            onPointerDown={grab} onPointerUp={release}>
            <LiquidPet markings={pet.markings} finish={pet.finish} color={pet.color} label={pet.name} look={look} mood={mood} ref={body} size={Math.round(160 * Math.sqrt(pet.scale))} />
          </button>
          <button type="button" className="absolute bottom-3 right-4 rounded-cg-md bg-[#18373d] px-3 py-1.5 text-small font-medium text-white hover:bg-[#102c31] focus-visible:outline-white" onClick={() => body.current?.dive()}>Dive</button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 bg-cg-panel px-4 py-3">
          <span className="text-small font-medium text-cg-muted-strong">Preview state</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Preview a mood">
            {LOOKS.map((look) => (
              <Button key={look.mood} aria-pressed={mood === look.mood} size="sm" variant={mood === look.mood ? "secondary" : "quiet"} onClick={() => {
                if (look.mood === "alert" && mood === "alert") body.current?.knock();
                else setMood(look.mood);
              }}>
                {look.label}
              </Button>
            ))}
          </div>
        </div>
      </section>

      <div className="my-5 grid gap-x-6 gap-y-5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))" }}>
      <Control title="Show on desktop">
        <div className="flex gap-1.5" role="radiogroup" aria-label="Show the companion">
          {MODES.map((mode) => (
            <Button key={mode.id} aria-checked={pet.mode === mode.id} role="radio" size="sm" variant={pet.mode === mode.id ? "secondary" : "quiet"} onClick={() => updatePet({ mode: mode.id })}>
              {mode.label}
            </Button>
          ))}
        </div>
      </Control>

      <Control title="Name">
        <input
          aria-label="Name"
          className="h-8 w-44 rounded-cg-md border border-cg-control bg-cg-panel px-2.5 text-ui text-cg-ink"
          maxLength={NAME_MAX}
          value={pet.name}
          onBlur={(event) => updatePet({ name: event.target.value.trim() || "Ata" })}
          onChange={(event) => updatePet({ name: event.target.value })}
        />
      </Control>

      <Control title="Finish">
        <div className="flex gap-1" role="group" aria-label="Surface finish">
          {(["glass", "satin"] as const).map((finish) => (
            <Button key={finish} aria-pressed={pet.finish === finish} size="sm" variant={pet.finish === finish ? "secondary" : "quiet"} onClick={() => updatePet({ finish })}>
              {finish === "glass" ? "Glass" : "Satin"}
            </Button>
          ))}
        </div>
      </Control>

      <Control title="Wing markings">
        {(["plain", "tide", "spots"] as const).map((markings) => (
          <Button key={markings} size="sm" aria-pressed={pet.markings === markings} variant={pet.markings === markings ? "secondary" : "quiet"} onClick={() => updatePet({ markings })}>
            {{ plain: "Plain", tide: "Stripes", spots: "Spots" }[markings]}
          </Button>
        ))}
      </Control>
      <Control title="Colour">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Colour">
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
      </Control>

      <Control title="Size">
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
      </Control>

      </div>
      <footer className="flex flex-wrap items-center gap-2 border-t border-cg-line pt-3">
        <p className="mr-auto max-w-sm text-small text-cg-muted-strong">Drag to move or double-click to dive. Click an alert to open its chat. Use <code>/pet</code> to show or hide your companion.</p>
        <Button size="sm" variant="quiet" onClick={() => resetPetPlace()}>Recenter</Button>
        <Button size="sm" variant="quiet" onClick={() => resetPet()}><RotateCcw aria-hidden="true" size={13} />Reset</Button>
      </footer>
    </div>
  );
}
