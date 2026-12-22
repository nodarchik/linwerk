"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface Turnstile {
  render(el: HTMLElement, options: { sitekey: string }): string;
  reset(id: string): void;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let loading: Promise<void> | undefined;
function load(): Promise<void> {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.onload = () => resolve();
    script.onerror = () => {
      loading = undefined;
      reject(new Error("Turnstile did not load"));
    };
    document.head.append(script);
  });
  return loading;
}

/**
 * What every form ends with: the trap for bots, the Turnstile check (only with NEXT_PUBLIC_TURNSTILE_SITE_KEY, and
 * loaded once the visitor starts on the form) and the link to the privacy policy. A token works once, so each new
 * `tries` asks for a fresh one.
 */
export function FormFoot({ tries }: { tries: number }) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string>(undefined);

  useEffect(() => {
    const el = box.current;
    const form = el?.closest("form");
    if (!SITE_KEY || !el || !form) return;
    let gone = false;
    const start = () =>
      load()
        .then(() => {
          if (!gone && !widget.current)
            widget.current = window.turnstile?.render(el, { sitekey: SITE_KEY });
        })
        .catch(() => form.addEventListener("focusin", start, { once: true }));
    form.addEventListener("focusin", start, { once: true });
    return () => {
      gone = true;
      form.removeEventListener("focusin", start);
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (tries && widget.current) window.turnstile?.reset(widget.current);
  }, [tries]);

  return (
    <>
      {/* a trap for bots: people neither see nor reach it */}
      <input
        type="text"
        name="website"
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        hidden
      />
      <div className="form-check" ref={box} />
      <p className="form-privacy">
        We use what you send to reply to you. See our <Link href="/privacy">privacy policy</Link>.
      </p>
    </>
  );
}
