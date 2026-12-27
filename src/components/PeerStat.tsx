import { useState } from 'react';
import { percentileRank } from '../lib/metrics';

export interface PeerGroup {
  label: string; // e.g. "Nifty 500 stocks", "IT companies in the Nifty 500"
  values: number[];
}

const QUARTILE = {
  1: { text: 'Top quartile', cls: 'q1' },
  2: { text: '2nd quartile', cls: 'q2' },
  3: { text: '3rd quartile', cls: 'q3' },
  4: { text: 'Bottom quartile', cls: 'q4' },
} as const;

export function ordinal(n: number) {
  const r = Math.round(n);
  const s = r % 100 >= 11 && r % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][r % 10] ?? 'th';
  return `${r}${s}`;
}

/**
 * A labelled metric tile. Hover or focus shows its percentile in each peer group.
 * `higherIsBetter`: true/false decides which end is "top quartile"; null = neutral (e.g. market cap).
 */
export function PeerStat({
  label,
  value,
  fmt,
  higherIsBetter = true,
  groups = [],
  help,
  tone,
  sub,
}: {
  label: string;
  value?: number;
  fmt: (v: number) => string;
  higherIsBetter?: boolean | null;
  groups?: PeerGroup[];
  help?: string;
  tone?: boolean;
  sub?: string;
}) {
  const [open, setOpen] = useState(false);
  const ranks = value === undefined ? [] : groups.map((g) => ({ g, r: percentileRank(value, g.values, higherIsBetter ?? true) })).filter((x) => x.r);
  const primary = ranks[0]?.r;
  const q = primary && higherIsBetter !== null ? QUARTILE[primary.quartile] : undefined;
  return (
    <div
      className="pstat"
      tabIndex={0}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      <div className="label">{label}</div>
      <div className="value num">
        <span className={tone && value !== undefined ? (value >= 0 ? 'pos' : 'neg') : ''}>{value === undefined ? '—' : fmt(value)}</span>
        {q && <span className={`qdot ${q.cls}`} aria-label={q.text} />}
      </div>
      {sub ? <div className="sub muted">{sub}</div> : primary ? <div className="sub muted">Median {fmt(primary.median)}</div> : null}
      {open && (help || ranks.length > 0 || groups.length > 0) && (
        <div className="tip" role="tooltip">
          {help && <div className="small muted" style={{ marginBottom: 6 }}>{help}</div>}
          {ranks.map(({ g, r }, i) => {
            const qq = QUARTILE[r!.quartile];
            // Headline percentile always reads "higher = better" (for P/E, volatility etc. the lowest value ranks 100th).
            const better = higherIsBetter === null ? r!.percentile : higherIsBetter ? r!.percentile : 100 - r!.percentile;
            return (
              <div key={g.label} style={{ marginTop: i ? 8 : 0 }}>
                <div className={`tip-q ${higherIsBetter === null ? '' : qq.cls}`}>
                  {ordinal(better)} percentile{higherIsBetter === null ? '' : ` · ${qq.text}`}
                </div>
                <div className="small">
                  {higherIsBetter === null ? 'Larger than' : higherIsBetter ? 'Higher than' : 'Lower than'} {Math.round(better)}% of {r!.n} {g.label}.
                </div>
                <div className="small muted">Median {fmt(r!.median)}</div>
              </div>
            );
          })}
          {value !== undefined && groups.length > 0 && !ranks.length && <div className="small muted">Not enough peer data to rank this yet.</div>}
        </div>
      )}
    </div>
  );
}
