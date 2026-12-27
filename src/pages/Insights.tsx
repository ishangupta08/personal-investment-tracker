import { usePortfolio } from '../hooks';
import type { Insight } from '../lib/insights';

const CATS: Insight['category'][] = ['Safety', 'Allocation', 'Concentration', 'Costs', 'Deposits', 'Tax', 'Housekeeping'];
const SEV_LABEL = { high: 'Important', medium: 'Worth a look', info: 'FYI' };

export function Insights() {
  const { insights, family } = usePortfolio();
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Insights</h1>
          <div className="muted small">
            Rule-based checks on {family ? 'your family’s' : 'your'} portfolio. General information, not personalised financial advice.
          </div>
        </div>
      </div>
      {!insights.length && <div className="card empty">Nothing to flag right now.</div>}
      {CATS.map((c) => {
        const items = insights.filter((i) => i.category === c);
        if (!items.length) return null;
        return (
          <div key={c} className="card">
            <div className="card-head">
              <h2>{c}</h2>
            </div>
            {items.map((i) => (
              <div key={i.id} className="insight">
                <span className={`sev ${i.severity}`} />
                <div className="row" style={{ gap: 8 }}>
                  <strong>{i.title}</strong>
                  <span className={`badge ${i.severity}`}>{SEV_LABEL[i.severity]}</span>
                </div>
                <span className="small muted">{i.detail}</span>
              </div>
            ))}
          </div>
        );
      })}
    </>
  );
}
