"use client";

import Link from "next/link";
import { useState } from "react";

/** The moving "We are hiring" strip above the footer, with a button that stops it. */
export function HiringStrip() {
  const [paused, setPaused] = useState(false);
  return (
    <div className={paused ? "hiring-box is-still" : "hiring-box"}>
      <Link className="hiring" href="/careers">
        <div className="hiring-track">
          <span>We are hiring</span>
          {Array.from({ length: 7 }, (_, i) => (
            <span key={i} aria-hidden="true">
              We are hiring
            </span>
          ))}
        </div>
      </Link>
      <button type="button" className="hiring-stop" onClick={() => setPaused(!paused)}>
        {paused ? "Play animation" : "Pause animation"}
      </button>
    </div>
  );
}
