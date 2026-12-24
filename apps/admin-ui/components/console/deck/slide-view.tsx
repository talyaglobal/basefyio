'use client';
// i18n-lint-disable-file -- presentations stay English: slide content, exported files and the deck model's messages

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isPlaceholder, ownerText, type Deck, type Slide, type Text } from '@/lib/decks/schema';
import { deckTheme as T, hex, listFontSize, STAGE_H, STAGE_W } from '@/lib/decks/theme';
import { bodyBottom, G } from '@/lib/decks/export/layout';

/**
 * One slide, drawn at the fixed 960 x 540 stage size and scaled to fit its container, so the
 * viewer, the thumbnails and fullscreen all show the same layout as the exports.
 */

export function OwnerTag() {
  return (
    <span
      className="mr-1.5 inline-block rounded px-1.5 py-px align-[0.1em] text-[0.62em] font-bold uppercase tracking-wide"
      style={{ background: hex(T.amber), color: '#fff' }}
    >
      Owner input
    </span>
  );
}

function Value({ v }: { v: Text }) {
  if (!isPlaceholder(v)) return <>{v}</>;
  return (
    <span className="rounded px-1" style={{ background: hex(T.amberSoft), color: hex(T.amber) }}>
      <OwnerTag />
      {ownerText(v.placeholder)}
    </span>
  );
}

function List({ items, size }: { items: Text[]; size: number }) {
  return (
    <ul className="space-y-[0.45em]" style={{ fontSize: size, lineHeight: 1.25 }}>
      {items.map((it, i) => (
        <li key={i} className="flex gap-3">
          <span
            className="mt-[0.5em] h-[0.3em] w-[0.3em] shrink-0 rounded-full"
            style={{ background: hex(isPlaceholder(it) ? T.amber : T.primary) }}
          />
          <span>
            <Value v={it} />
          </span>
        </li>
      ))}
    </ul>
  );
}

function Body({ slide }: { slide: Slide }) {
  const style = {
    position: 'absolute' as const,
    left: G.padX,
    right: G.padX,
    top: G.bodyY,
    height: bodyBottom(slide) - G.bodyY,
    overflow: 'hidden' as const,
  };
  if (slide.kind === 'bullets') {
    return (
      <div style={style}>
        <List items={slide.bullets ?? []} size={listFontSize((slide.bullets ?? []).length)} />
      </div>
    );
  }
  if (slide.kind === 'table' && slide.table) {
    const t = slide.table;
    const dense = t.rows.length > 7 || t.columns.length > 4;
    return (
      <div style={style}>
        <table className="w-full border-collapse" style={{ fontSize: dense ? 13 : 15 }}>
          <thead>
            <tr>
              {t.columns.map((c, i) => (
                <th
                  key={i}
                  className="border px-2.5 py-1.5 text-left font-semibold"
                  style={{ background: hex(T.primarySoft), borderColor: hex(T.border) }}
                >
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r, ri) => (
              <tr key={ri}>
                {r.map((c, ci) => (
                  <td
                    key={ci}
                    className={`border px-2.5 py-1.5 align-top ${ci === 0 && t.columns[0] === '' ? 'font-semibold' : ''}`}
                    style={{ borderColor: hex(T.border) }}
                  >
                    <Value v={c} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {t.caption && (
          <p className="mt-2 italic" style={{ fontSize: 11, color: hex(T.muted) }}>
            {t.caption}
          </p>
        )}
      </div>
    );
  }
  if (slide.kind === 'stats' && slide.stats) {
    const perRow = slide.stats.length <= 3 ? slide.stats.length : Math.ceil(slide.stats.length / 2);
    return (
      <div style={{ ...style, display: 'grid', gap: 16, gridTemplateColumns: `repeat(${perRow}, 1fr)`, alignContent: 'start' }}>
        {slide.stats.map((st, i) => {
          const ph = isPlaceholder(st.value);
          return (
            <div
              key={i}
              className="flex min-h-[120px] flex-col border p-3.5"
              style={{
                background: hex(ph ? T.amberSoft : T.background),
                borderColor: hex(ph ? T.amber : T.border),
              }}
            >
              <div className="text-[11px] font-bold uppercase tracking-wide" style={{ color: hex(T.muted) }}>
                {st.label}
              </div>
              <div
                className={ph ? 'mt-2 text-[14px]' : 'mt-1.5 text-[34px] font-bold'}
                style={{ color: hex(ph ? T.amber : T.primary) }}
              >
                {ph ? <Value v={st.value} /> : (st.value as string)}
              </div>
              {st.hint && (
                <div className="mt-auto pt-2 text-[11px]" style={{ color: hex(T.muted) }}>
                  {st.hint}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }
  if (slide.kind === 'two-column' && slide.columns) {
    return (
      <div style={{ ...style, display: 'grid', gap: 24, gridTemplateColumns: '1fr 1fr' }}>
        {slide.columns.map((col, i) => (
          <div key={i} className="border p-4" style={{ background: hex(T.background), borderColor: hex(T.border) }}>
            <div className="mb-3 text-[18px] font-bold" style={{ color: hex(T.primary) }}>
              {col.title}
            </div>
            <List items={col.bullets} size={Math.min(17, listFontSize(col.bullets.length + 1))} />
          </div>
        ))}
      </div>
    );
  }
  return null;
}

function Cover({ slide }: { slide: Slide }) {
  const closing = slide.kind === 'closing';
  return (
    <div style={{ position: 'absolute', left: G.padX, right: G.padX, top: 150, bottom: G.h - bodyBottom(slide), overflow: 'hidden' }}>
      {slide.kicker && (
        <div className="text-[15px] font-bold uppercase tracking-wider" style={{ color: hex(T.primary) }}>
          {slide.kicker}
        </div>
      )}
      <div className="mt-1 font-bold leading-[1.1]" style={{ fontSize: closing ? 48 : 58, color: hex(T.foreground) }}>
        {slide.title}
      </div>
      {slide.subtitle && (
        <div
          className={`mt-3 text-[24px] ${closing ? 'font-bold' : ''}`}
          style={{ color: hex(closing ? T.primary : T.muted) }}
        >
          <Value v={slide.subtitle} />
        </div>
      )}
      {slide.bullets?.length ? (
        <div className="mt-6">
          <List items={slide.bullets} size={21} />
        </div>
      ) : null}
    </div>
  );
}

/** The slide at stage size (960 x 540). Wrap in <ScaledStage> to fit a container. */
export function SlideCanvas({ deck, slide, index }: { deck: Deck; slide: Slide; index: number }) {
  const cover = slide.kind === 'title' || slide.kind === 'closing';
  return (
    <div
      className="relative select-none overflow-hidden font-sans"
      style={{ width: STAGE_W, height: STAGE_H, background: hex(T.surface), color: hex(T.foreground) }}
    >
      <div style={{ position: 'absolute', inset: '0 0 auto 0', height: G.accentH, background: hex(T.primary) }} />
      {cover ? (
        <Cover slide={slide} />
      ) : (
        <>
          {slide.kicker && (
            <div
              className="absolute text-[13px] font-bold uppercase tracking-wider"
              style={{ left: G.padX, top: G.kickerY, color: hex(T.primary) }}
            >
              {slide.kicker}
            </div>
          )}
          <div
            className="absolute line-clamp-2 text-[34px] font-bold leading-[1.15]"
            style={{ left: G.padX, right: G.padX, top: G.titleY }}
          >
            {slide.title}
          </div>
          <Body slide={slide} />
        </>
      )}
      {slide.placeholder && (
        <div
          className="absolute flex items-center truncate border px-2.5 text-[13px]"
          style={{
            left: G.padX,
            right: G.padX,
            top: G.footerY - G.bannerH - 8,
            height: G.bannerH,
            background: hex(T.amberSoft),
            borderColor: hex(T.amber),
            color: hex(T.amber),
          }}
        >
          <OwnerTag />
          <span className="truncate">{ownerText(slide.placeholder)}</span>
        </div>
      )}
      <div
        className="absolute flex items-center justify-between text-[12px]"
        style={{ left: G.padX, right: G.padX, top: G.footerY, color: hex(T.muted) }}
      >
        <span>
          {deck.title}
          {deck.subtitle ? ` · ${deck.subtitle}` : ''}
        </span>
        {deck.confidential && (
          <span className="font-bold" style={{ color: hex(T.amber) }}>
            Confidential
          </span>
        )}
        <span>
          {index + 1} / {deck.slides.length}
        </span>
      </div>
    </div>
  );
}

/** Scales its 960 x 540 child to the container's width (or to fit both sides when `fit`). */
export function ScaledStage({ children, fit = false, className }: { children: ReactNode; fit?: boolean; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const s = fit ? Math.min(r.width / STAGE_W, r.height / STAGE_H) : r.width / STAGE_W;
      setScale(s > 0 ? s : 0);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);
  return (
    <div
      ref={ref}
      className={className}
      style={fit ? { position: 'relative', width: '100%', height: '100%' } : { position: 'relative', width: '100%', aspectRatio: '16 / 9' }}
    >
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          width: STAGE_W,
          height: STAGE_H,
          transform: `translate(-50%, -50%) scale(${scale})`,
          visibility: scale ? 'visible' : 'hidden',
        }}
      >
        {children}
      </div>
    </div>
  );
}
