import { useEffect, useState } from "react";
import { Icon } from "./ui.tsx";

const THEME_KEY = "stockpilot-theme";

export function useTheme() {
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
    return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);
  return [theme, () => setTheme((t) => (t === "dark" ? "light" : "dark"))] as const;
}

export function ThemeButton({ theme, toggle }: { theme: string; toggle: () => void }) {
  return (
    <button className="btn ghost icon-only" onClick={toggle} aria-label="Switch light or dark theme">
      <Icon name={theme === "dark" ? "sun" : "moon"} />
    </button>
  );
}
