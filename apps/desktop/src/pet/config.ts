/** The colours offered for the companion's body. */
export const COLORS = ["#191a1e", "#8b7cc8", "#5b8def", "#3fa58a", "#e2a03f", "#e0695f", "#d974a6", "#7a8794", "#f2efe9"] as const;

/** `pet` is the companion on screen, `off` nothing. (`mini`, from older versions, is read as `pet`.) */
export type PetMode = "pet" | "off";

export type Markings = "plain" | "tide" | "spots";
export type Finish = "glass" | "satin";

export type PetConfig = {
  mode: PetMode;
  finish: Finish;
  markings: Markings;
  name: string;
  color: string;
  /** 0.6 to 1.8: how large it is drawn, as a share of its normal size. */
  scale: number;
};

export const DEFAULT_PET: PetConfig = {
  mode: "off",
  finish: "glass",
  markings: "plain",
  name: "Ata",
  color: COLORS[0],
  scale: 1,
};

export const SCALE = { min: 0.6, max: 1.8, step: 0.1 } as const;
/** How many logical pixels wide the body is drawn at a scale of 1. */
export const BASE_SIZE = 120;
export const NAME_MAX = 24;
export const STORAGE_KEY = "ataraxia.pet";
/** Where it stands on the screen is kept apart from the looks: the companion's own window writes it. */
export const PLACE_KEY = "ataraxia.pet.place";

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** What was stored, made into something safe to use: anything unreadable falls back to the default. */
export function sanitize(raw: unknown): PetConfig {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const name = typeof source.name === "string" ? source.name.replace(/\s+/g, " ").trim().slice(0, NAME_MAX) : "";
  return {
    mode: source.mode === "pet" || source.mode === "mini" ? "pet" : "off",
    markings: source.markings === "tide" || source.markings === "spots" ? source.markings : DEFAULT_PET.markings,
    finish: source.finish === "satin" ? "satin" : "glass",
    name: name || DEFAULT_PET.name,
    color: typeof source.color === "string" && /^#[0-9a-fA-F]{6}$/.test(source.color) ? source.color.toLowerCase() : DEFAULT_PET.color,
    scale: typeof source.scale === "number" && Number.isFinite(source.scale) ? Math.round(clamp(source.scale, SCALE.min, SCALE.max) * 10) / 10 : 1,
  };
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadPet(storage: Pick<Storage, "getItem"> | null = safeStorage()): PetConfig {
  try {
    const text = storage?.getItem(STORAGE_KEY);
    return sanitize(text ? JSON.parse(text) : null);
  } catch {
    return { ...DEFAULT_PET };
  }
}

export function savePet(config: PetConfig, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Storage full or blocked: the pet keeps working, it only forgets after a restart.
  }
}

/** How many logical pixels wide it is drawn. */
export const sizeOf = (config: Pick<PetConfig, "scale">) => Math.round(BASE_SIZE * config.scale);

/** Where its body stands: the top left corner, in logical pixels of the desktop. */
export type PetPlace = { x: number; y: number };

export function loadPlace(storage: Pick<Storage, "getItem"> | null = safeStorage()): PetPlace | null {
  try {
    const value = JSON.parse(storage?.getItem(PLACE_KEY) ?? "null") as Partial<PetPlace> | null;
    return value && Number.isFinite(value.x) && Number.isFinite(value.y) ? { x: value.x as number, y: value.y as number } : null;
  } catch {
    return null;
  }
}

export function savePlace(place: PetPlace | null, storage: Pick<Storage, "setItem" | "removeItem"> | null = safeStorage()): void {
  try {
    if (place) storage?.setItem(PLACE_KEY, JSON.stringify(place));
    else storage?.removeItem(PLACE_KEY);
  } catch {
    // It only forgets where it stood after a restart.
  }
}
