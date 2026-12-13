import { useEffect, useState } from "react";
import { DataScreen } from "./ui/DataScreen";
import { PrioritiesScreen } from "./ui/PrioritiesScreen";
import { SetupScreen } from "./ui/SetupScreen";
import { ExportScreen } from "./ui/ExportScreen";
import { TimetableScreen } from "./ui/TimetableScreen";
import { useStore } from "./state/store";

const SCREENS = [
  { id: "data", label: "Data", render: () => <DataScreen /> },
  { id: "setup", label: "Setup", render: () => <SetupScreen /> },
  { id: "priorities", label: "Priorities", render: () => <PrioritiesScreen /> },
  { id: "timetable", label: "Timetable", render: () => <TimetableScreen /> },
  { id: "export", label: "Export", render: () => <ExportScreen /> },
] as const;

type ScreenId = (typeof SCREENS)[number]["id"];

function screenFromHash(): ScreenId {
  const id = window.location.hash.replace("#", "");
  return (SCREENS.find((s) => s.id === id)?.id ?? "data") as ScreenId;
}

export function App() {
  const [screen, setScreen] = useState<ScreenId>(screenFromHash);
  const { csvName } = useStore();

  useEffect(() => {
    const onHash = () => setScreen(screenFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const go = (id: ScreenId) => {
    window.location.hash = id;
    setScreen(id);
  };

  const current = SCREENS.find((s) => s.id === screen) ?? SCREENS[0];

  return (
    <>
      <header className="app-header">
        <div className="brand">
          <div className="brand-mark">ENG</div>
          Classroom Scheduler
        </div>
        <nav className="tabs" role="tablist">
          {SCREENS.map((s, i) => (
            <button
              key={s.id}
              role="tab"
              className="tab"
              aria-selected={s.id === screen}
              onClick={() => go(s.id)}
            >
              <span className="tab-step">{i + 1}</span>
              {s.label}
            </button>
          ))}
        </nav>
        <div className="header-meta">
          <span title="Curriculum source">{csvName}</span>
        </div>
      </header>
      <main>{current.render()}</main>
    </>
  );
}
