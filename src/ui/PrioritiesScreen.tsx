import { Fragment, useMemo, useState } from "react";
import {
  BOOST_POINTS_PER_STEP,
  DEFAULT_WEIGHTS,
  explainScore,
  FACTORS,
  MAX_BOOST,
  type FactorId,
  type ScoredSession,
} from "../domain/priority";
import type { Pin } from "../domain/scheduler";
import type { Session } from "../domain/sessions";
import { DAY_LONG_NAMES, DAY_NAMES, formatClock, formatDuration, roomTypeLabel, slotStarts } from "../domain/setup";
import type { Placement } from "../domain/validate";
import { usePins } from "../state/pins";
import { useStore, type PrioritySettings } from "../state/store";

function usePriorities() {
  const { state, update } = useStore();
  const setPriorities = (recipe: (p: PrioritySettings) => PrioritySettings) =>
    update((s) => ({ ...s, priorities: recipe(s.priorities) }));
  return { priorities: state.priorities, setPriorities };
}

export function sessionLabel(s: ScoredSession["session"]): string {
  const part = s.meetings === 1 ? s.kind : s.kind === "lab" ? `lab group ${s.meeting}/${s.meetings}` : `lecture ${s.meeting}/${s.meetings}`;
  return `${part} · ${formatDuration(s.minutes)}`;
}

export function PrioritiesScreen() {
  const { order, state } = useStore();
  return (
    <div className="screen">
      <div className="screen-head">
        <div>
          <h2>Priorities</h2>
          <p>
            Sessions are scheduled top to bottom. Each score is a weighted average of the factors below, from 0 to 100,
            plus any manual boost. Moving a slider reorders the list right away.
          </p>
        </div>
        <span className="badge badge-accent">
          Term {state.setup.term} · {order.scored.length} sessions
        </span>
      </div>
      <WeightsCard />
      <PressureCard />
      <OrderedList />
    </div>
  );
}

function WeightsCard() {
  const { priorities, setPriorities } = usePriorities();
  const { weights } = priorities;
  const setWeight = (id: FactorId, value: number) =>
    setPriorities((p) => ({ ...p, weights: { ...p.weights, factors: { ...p.weights.factors, [id]: value } } }));
  return (
    <div className="card">
      <div className="card-head">
        <h3>Weights</h3>
        <div className="row">
          <label className="check">
            <input
              type="checkbox"
              checked={weights.boostEnabled}
              onChange={() => setPriorities((p) => ({ ...p, weights: { ...p.weights, boostEnabled: !p.weights.boostEnabled } }))}
            />
            Manual boosts on ({BOOST_POINTS_PER_STEP} points per step)
          </label>
          <button className="btn btn-small btn-ghost" onClick={() => setPriorities((p) => ({ ...p, weights: DEFAULT_WEIGHTS }))}>
            Reset weights
          </button>
        </div>
      </div>
      <div className="weights">
        {FACTORS.map((f) => (
          <div key={f.id} className="weight">
            <span className="weight-swatch" style={{ background: `var(--f-${f.id})` }} />
            <span className="weight-name">{f.label}</span>
            <span className="weight-value" data-testid={`weight-${f.id}`}>
              {weights.factors[f.id]}
            </span>
            <input
              type="range"
              min={0}
              max={10}
              step={1}
              value={weights.factors[f.id]}
              aria-label={`${f.label} weight`}
              onChange={(e) => setWeight(f.id, Number(e.target.value))}
            />
            <span className="weight-help">{f.help}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function PressureCard() {
  const { order } = useStore();
  const rows = order.pressures.filter((p) => p.demandMinutes > 0 || p.rooms > 0);
  return (
    <div className="card">
      <div className="card-head">
        <h3>Room scarcity by room type</h3>
        <p>
          Booked share = hours needed this term ÷ hours open. Chance all are busy = booked share to the power of the
          number of rooms. The tightest type scores 1.
        </p>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Room type</th>
              <th className="num">Rooms</th>
              <th className="num">Hours needed</th>
              <th className="num">Hours open</th>
              <th className="num">Booked</th>
              <th className="num">All busy</th>
              <th className="num">Scarcity</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.type}>
                <td>{roomTypeLabel(p.type)}</td>
                <td className="num">{p.rooms}</td>
                <td className="num">{(p.demandMinutes / 60).toFixed(1)}</td>
                <td className="num">{(p.supplyMinutes / 60).toFixed(0)}</td>
                <td className="num">{Math.round(p.booked * 100)}%</td>
                <td className="num">{p.allBusy < 0.001 && p.allBusy > 0 ? "<0.1%" : `${(p.allBusy * 100).toFixed(1)}%`}</td>
                <td className="num">
                  <strong>{p.factor.toFixed(2)}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PinEditor({ session: s, placed, onDone }: { session: Session; placed: Placement | undefined; onDone: () => void }) {
  const { state } = useStore();
  const { setPin } = usePins();
  const grid = state.setup.grid;
  const days = [...grid.days].sort((a, b) => a - b);
  const [day, setDay] = useState(placed?.day ?? days[0] ?? 0);
  const [start, setStart] = useState(placed?.start ?? grid.start);
  const starts = slotStarts(grid, s.minutes);
  const atCurrent = placed !== undefined && placed.day === day && placed.start === start;
  return (
    <div className="pin-editor" data-testid="pin-editor">
      <span>
        Pin <strong>{s.code}</strong> · {s.sectionId} to
      </span>
      <select aria-label="Pin day" value={day} onChange={(e) => setDay(Number(e.target.value))}>
        {days.map((d) => (
          <option key={d} value={d}>
            {DAY_LONG_NAMES[d]}
          </option>
        ))}
      </select>
      <span>at</span>
      <select aria-label="Pin time" value={start} onChange={(e) => setStart(Number(e.target.value))}>
        {starts.map((t) => (
          <option key={t} value={t}>
            {formatClock(t)}–{formatClock(t + s.minutes)}
          </option>
        ))}
      </select>
      <button
        className="btn btn-small btn-primary"
        onClick={() => {
          setPin(s.id, { day, start, roomId: atCurrent ? placed.roomId : null });
          onDone();
        }}
      >
        Pin
      </button>
      <button className="btn btn-small btn-ghost" onClick={onDone}>
        Cancel
      </button>
      <span className="muted small">
        {atCurrent
          ? "This is where the current timetable has it."
          : "Regenerate the timetable to apply this pin. Use it for times another department has already set."}
      </span>
    </div>
  );
}

function OrderedList() {
  const { order, term, state } = useStore();
  const { setPriorities } = usePriorities();
  const { pins, setPin } = usePins();
  const [sectionFilter, setSectionFilter] = useState("");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const placedById = useMemo(
    () => new Map((state.timetable.saved?.placements ?? []).map((p) => [p.sessionId, p])),
    [state.timetable.saved],
  );

  const leadCodeByUnit = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of order.scored) if (s.unitLead) map.set(s.session.unitId, s.session.code);
    return map;
  }, [order]);

  const rows = order.scored
    .map((s, i) => ({ s, rank: i + 1 }))
    .filter(({ s }) => !sectionFilter || s.session.sectionId === sectionFilter)
    .filter(({ s }) => {
      if (!query.trim()) return true;
      const q = query.trim().toLowerCase();
      return s.session.code.toLowerCase().includes(q) || s.session.title.toLowerCase().includes(q);
    });

  const setBoost = (code: string, value: number) =>
    setPriorities((p) => {
      const boosts = { ...p.boosts };
      if (value === 0) delete boosts[code];
      else boosts[code] = value;
      return { ...p, boosts };
    });

  return (
    <div className="card">
      <div className="card-head">
        <h3>Scheduling order</h3>
        <div className="row">
          <select value={sectionFilter} onChange={(e) => setSectionFilter(e.target.value)} aria-label="Filter by section">
            <option value="">All sections</option>
            {term.sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id}
              </option>
            ))}
          </select>
          <input type="text" placeholder="Find a course" value={query} onChange={(e) => setQuery(e.target.value)} style={{ width: 160 }} />
        </div>
      </div>
      <div className="legend" style={{ marginBottom: 10 }}>
        {FACTORS.map((f) => (
          <span key={f.id}>
            <span className="weight-swatch" style={{ background: `var(--f-${f.id})` }} />
            {f.label}
          </span>
        ))}
        <span>
          <span className="weight-swatch" style={{ background: "var(--f-boost)" }} />
          Manual boost
        </span>
      </div>
      <div className="priority-list" data-testid="priority-list">
        {rows.map(({ s, rank }) => (
          <Fragment key={s.session.id}>
            <PriorityRow
              s={s}
              rank={rank}
              leadCode={leadCodeByUnit.get(s.session.unitId)}
              pin={pins[s.session.id]}
              onBoost={setBoost}
              onUnpin={() => setPin(s.session.id, null)}
              onPin={() => setEditing(editing === s.session.id ? null : s.session.id)}
            />
            {editing === s.session.id && (
              <PinEditor session={s.session} placed={placedById.get(s.session.id)} onDone={() => setEditing(null)} />
            )}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

function PriorityRow({
  s,
  rank,
  leadCode,
  pin,
  onBoost,
  onUnpin,
  onPin,
}: {
  s: ScoredSession;
  rank: number;
  leadCode: string | undefined;
  pin: Pin | undefined;
  onBoost: (code: string, value: number) => void;
  onUnpin: () => void;
  onPin: () => void;
}) {
  return (
    <div
      className={`prio-row${s.unitLead ? "" : " rides-along"}`}
      data-testid="prio-row"
      data-session-id={s.session.id}
      data-room-type={s.session.roomType}
      data-students={s.session.students}
      data-kind={s.session.kind}
    >
      <div className="prio-rank">{rank}</div>
      <div className="prio-label">
        <strong title={s.session.title}>
          {s.session.code} · {s.session.sectionId}
        </strong>
        <span className="muted small">
          {sessionLabel(s.session)} · {roomTypeLabel(s.session.roomType)}
          {s.session.getsRoom ? "" : ` · room by ${s.session.department}`}
          {!s.unitLead &&
            leadCode !== s.session.code &&
            ` · placed with ${leadCode}`}
        </span>
      </div>
      <div className="prio-score" data-testid="prio-score">
        {Math.round(s.score)}
      </div>
      <div>
        <div className="stack">
          {FACTORS.map((f) =>
            s.points[f.id] > 0 ? (
              <span
                key={f.id}
                style={{ width: `${s.points[f.id]}%`, background: `var(--f-${f.id})` }}
                title={`${f.label}: ${s.factors[f.id].toFixed(2)} × weight → ${s.points[f.id].toFixed(1)} points. ${s.notes[f.id]}`}
              />
            ) : null,
          )}
          {s.boostPoints > 0 && (
            <span style={{ width: `${s.boostPoints}%`, background: "var(--f-boost)" }} title={`Manual boost +${s.boost}`} />
          )}
        </div>
        <div className="prio-explain" title={FACTORS.map((f) => `${f.label}: ${s.notes[f.id]}`).join("\n")}>
          {explainScore(s)}
        </div>
      </div>
      <div className="boost" title={`Manual boost for every ${s.session.code} session`}>
        <button
          className="btn btn-small"
          aria-label={`Lower ${s.session.code}`}
          disabled={s.boost <= -MAX_BOOST}
          onClick={() => onBoost(s.session.code, s.boost - 1)}
        >
          −
        </button>
        <span className="boost-value">{s.boost > 0 ? `+${s.boost}` : s.boost}</span>
        <button
          className="btn btn-small"
          aria-label={`Raise ${s.session.code}`}
          disabled={s.boost >= MAX_BOOST}
          onClick={() => onBoost(s.session.code, s.boost + 1)}
        >
          +
        </button>
      </div>
      <div>
        {pin ? (
          <button
            className="btn btn-small pin-button"
            aria-label={`Unpin ${s.session.code} ${s.session.sectionId}`}
            title={`Pinned to ${DAY_LONG_NAMES[pin.day]} ${formatClock(pin.start)}. Click to unpin.`}
            data-testid="prio-pinned"
            onClick={onUnpin}
          >
            📌 {DAY_NAMES[pin.day]} {formatClock(pin.start)}
          </button>
        ) : (
          <button
            className="btn btn-small btn-ghost pin-button"
            aria-label={`Pin ${s.session.code} ${s.session.sectionId}`}
            onClick={onPin}
          >
            Pin…
          </button>
        )}
      </div>
    </div>
  );
}
