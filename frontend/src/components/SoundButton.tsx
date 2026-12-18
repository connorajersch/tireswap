import { useState } from "react";
import type { Ratchet } from "../lib/ratchet";

const SoundButton = ({ ratchet }: { ratchet: Ratchet }) => {
  const [on, setOn] = useState(ratchet.enabled);
  return (
    <button
      type="button"
      className={`sound-button${on ? " is-on" : ""}`}
      aria-pressed={on}
      aria-label="Ratchet sound"
      onClick={() => {
        ratchet.setEnabled(!on);
        setOn(!on);
      }}
    >
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 9v6h4l5 4V5L8 9z" />
        <path
          d={
            on ? "M17 9c1.4 1.8 1.4 4.2 0 6M20 6c3 3.6 3 8.4 0 12" : "M17 9l5 6M22 9l-5 6"
          }
        />
      </svg>
    </button>
  );
};

export default SoundButton;
