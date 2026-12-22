import { DEMO_STORAGE_KEYS } from "./backend.ts";
import { Icon } from "./ui.tsx";

export function resetDemo() {
  for (const k of DEMO_STORAGE_KEYS) localStorage.removeItem(k);
  sessionStorage.clear();
  location.hash = "/";
  location.reload();
}

export function DemoBanner() {
  return (
    <div className="demo-banner" role="note">
      <Icon name="alert" />
      <span><strong>Demo mode.</strong> Fictional company, products and people. Everything runs and stays in this browser.</span>
      <button className="linkish" onClick={resetDemo}>Reset demo data</button>
    </div>
  );
}
