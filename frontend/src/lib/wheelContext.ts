import { createContext, useContext, useSyncExternalStore } from "react";
import type { Place } from "./place";
import type { WheelEngine, WheelSnapshot } from "./wheel";

export type Shell = {
  wheel: WheelEngine;
  /** The last place picked anywhere, so "My swap" and the map agree on it. */
  place: Place | null;
  setPlace: (place: Place | null) => void;
};

export const ShellContext = createContext<Shell | null>(null);

export const useShell = (): Shell => {
  const shell = useContext(ShellContext);
  if (!shell) {
    throw new Error("useShell must be used inside AppLayout");
  }
  return shell;
};

/** Used at build time and while hydrating, since the visitor's date is not known yet. */
const BUILD_SNAPSHOT: WheelSnapshot = { day: 1, dragging: false, playing: false };

/** Re-renders on every day the tire passes, so keep components that use it small. */
export const useWheelState = (): WheelSnapshot => {
  const { wheel } = useShell();
  return useSyncExternalStore(wheel.subscribe, wheel.getSnapshot, () => BUILD_SNAPSHOT);
};
