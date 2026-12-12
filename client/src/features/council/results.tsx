import { useEffect, useRef, useState } from 'react';
import { Trophy } from 'lucide-react';
import type { CouncilVoteView } from './types';

/** «3 votos», «1 voto». */
export const votesText = (n: number) => `${n} ${n === 1 ? 'voto' : 'votos'}`;
export const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
/** «TYAMDX» → «TYA MDX»; «642651» → «642 651». */
export const spaced = (code: string) => (code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code);

/** Cuánto falta para que cierre, con el reloj del servidor (por si el del celular está corrido). */
export function useRemaining(closesAt: string | null | undefined, serverNow: string | null | undefined) {
  const offset = useRef(0);
  useEffect(() => {
    if (serverNow) offset.current = new Date(serverNow).getTime() - Date.now();
  }, [serverNow]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!closesAt) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [closesAt]);
  return closesAt ? Math.max(0, new Date(closesAt).getTime() - (now + offset.current)) : 0;
}

/** Resultado de una votación cerrada: barras por opción y quién sacó más (cada voto vale 1). */
export function VoteResult({ vote, myChoiceLabel }: { vote: CouncilVoteView; myChoiceLabel?: string | null }) {
  const t = vote.tallies ?? {};
  const rows = vote.options.map((o) => ({ ...o, count: t[o.key]?.count ?? 0 }));
  const total = rows.reduce((n, r) => n + r.count, 0);
  const max = Math.max(0, ...rows.map((r) => r.count));
  const leaders = max > 0 ? rows.filter((r) => r.count === max) : [];
  return (
    <div className="cv-result">
      <ul className="cv-bars">
        {rows.map((r) => {
          const pct = total ? Math.round((r.count / total) * 100) : 0;
          const lead = leaders.length === 1 && leaders[0].key === r.key;
          return (
            <li key={r.key} className={lead ? 'lead' : ''}>
              <div className="cv-bar-head">
                <span className="cv-bar-label">
                  {lead ? <Trophy aria-hidden /> : null}
                  {r.label}
                </span>
                <span className="cv-bar-num">
                  {votesText(r.count)} <span className="muted">({pct}%)</span>
                </span>
              </div>
              <div className="cv-bar" aria-hidden>
                <span style={{ width: `${pct}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
      <p className="cv-result-foot muted">
        {leaders.length > 1 ? <strong className="cv-tie">Empate entre {leaders.map((l) => l.label).join(' y ')}. </strong> : null}
        Votaron {vote.votersCount} de {vote.presentCount} presentes · {vote.anonymous ? 'secreta' : 'a la vista'}
        {myChoiceLabel ? ` · Tu voto: ${myChoiceLabel}` : ''}
      </p>
    </div>
  );
}
