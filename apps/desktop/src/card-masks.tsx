import { useRef, useState } from 'react';
import type { CardMask } from './api.ts';
import { t } from './i18n.ts';

/**
 * Covering parts of a card's picture.
 *
 * A clipped theorem is a ready-made question once its conclusion is covered: nothing to type, and
 * what has to be recalled is exactly what the lecturer wrote. The boxes are kept as fractions of
 * the picture, so they sit on the same words at any size.
 */

/** The first picture of a back, as the notes write one: `![clip](/api/notes/clips/…)`. Only our own. */
export function firstPicture(back: string): string | null {
  const match = /!\[[^\]\n]*\]\((\/api\/notes\/clips\/[0-9a-fA-F-]{36})\)/.exec(back);
  return match?.[1] ?? null;
}

/** The picture with its covered regions — what the front of such a card shows. */
export function MaskedPicture({ src, masks }: { src: string; masks: readonly CardMask[] }) {
  return (
    <div className="masked">
      <img src={src} alt="" draggable={false} />
      {masks.map((m, i) => (
        <span key={i} className="mask" style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%`, width: `${m.w * 100}%`, height: `${m.h * 100}%` }} />
      ))}
    </div>
  );
}

/** Drag a box over what must be recalled; click a box to take it off. */
export function MaskEditor({ src, masks, onChange }: { src: string; masks: readonly CardMask[]; onChange: (masks: CardMask[]) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [drawing, setDrawing] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  const at = (e: React.PointerEvent): { x: number; y: number } => {
    const rect = box.current!.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  };
  const rectOf = (d: { x0: number; y0: number; x1: number; y1: number }): CardMask => ({
    x: Math.min(d.x0, d.x1),
    y: Math.min(d.y0, d.y1),
    w: Math.abs(d.x1 - d.x0),
    h: Math.abs(d.y1 - d.y0),
  });
  const live = drawing ? rectOf(drawing) : null;

  return (
    <div
      ref={box}
      className="masked editing"
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).classList.contains('mask')) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const p = at(e);
        setDrawing({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
      }}
      onPointerMove={(e) => {
        if (!drawing) return;
        const p = at(e);
        setDrawing({ ...drawing, x1: p.x, y1: p.y });
      }}
      onPointerUp={() => {
        if (!drawing) return;
        const made = rectOf(drawing);
        setDrawing(null);
        // A click is not a box.
        if (made.w > 0.02 && made.h > 0.02 && masks.length < 24) onChange([...masks, made]);
      }}
    >
      <img src={src} alt="" draggable={false} />
      {masks.map((m, i) => (
        <span
          key={i}
          className="mask"
          title={t('masks.click_to_uncover')}
          style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%`, width: `${m.w * 100}%`, height: `${m.h * 100}%` }}
          onClick={() => onChange(masks.filter((_, j) => j !== i))}
        />
      ))}
      {live && <span className="mask live" style={{ left: `${live.x * 100}%`, top: `${live.y * 100}%`, width: `${live.w * 100}%`, height: `${live.h * 100}%` }} />}
    </div>
  );
}
