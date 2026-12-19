'use client';

import { type PointerEvent, useRef, useState } from 'react';
import { Check, Chevrons } from './Icons';

/**
 * Slide to confirm. Used for the one irreversible tap a volunteer makes on the road (Delivered),
 * so a pocket or a bump cannot fire it. Keyboard and screen-reader users press the knob instead:
 * Enter/Space on a focused button is already deliberate.
 */
export function SlideToConfirm({ label, ariaLabel, doneLabel, onConfirm, disabled = false }: { label: string; ariaLabel?: string; doneLabel: string; onConfirm: () => void; disabled?: boolean }) {
  const track = useRef<HTMLDivElement>(null);
  const start = useRef<number | null>(null);
  const [x, setX] = useState(0);
  const [done, setDone] = useState(false);
  const [dragging, setDragging] = useState(false);

  const max = () => (track.current ? track.current.clientWidth - 3.4 * 16 - 0.6 * 16 : 1);

  function fire() {
    if (done || disabled) return;
    setDone(true);
    setX(max());
    onConfirm();
  }

  function down(e: PointerEvent<HTMLButtonElement>) {
    if (disabled || done) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = e.clientX - x;
    setDragging(true);
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    if (start.current == null) return;
    setX(Math.max(0, Math.min(max(), e.clientX - start.current)));
  }
  function up() {
    if (start.current == null) return;
    start.current = null;
    setDragging(false);
    if (x > max() * 0.82) fire();
    else setX(0);
  }

  const knobStyle = { transform: `translateX(${x}px)`, transition: dragging ? 'none' : 'transform 0.35s cubic-bezier(0.2,0.8,0.2,1)' };
  const fillStyle = { width: `calc(${x}px + 4rem)`, transition: dragging ? 'none' : 'width 0.35s cubic-bezier(0.2,0.8,0.2,1)' };

  return (
    <div ref={track} className={`slide${done ? ' done' : ''}`} aria-disabled={disabled || undefined}>
      <span className="fill" style={fillStyle} aria-hidden />
      <span className="hint" aria-hidden style={{ color: x > 40 ? 'var(--ink)' : undefined }}>
        {done ? doneLabel : label}
        {!done && (
          <span className="chev">
            <Chevrons size={18} />
          </span>
        )}
      </span>
      <button
        type="button"
        className="knob"
        style={knobStyle}
        disabled={disabled}
        aria-label={ariaLabel ?? label}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onClick={(e) => {
          // A real click (keyboard, assistive tech) has detail 0; a drag release has detail >= 1.
          if (e.detail === 0) fire();
        }}
      >
        {done ? <Check size={24} /> : <Chevrons size={24} />}
      </button>
    </div>
  );
}
