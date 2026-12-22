// @vitest-environment jsdom
// UI test of the demo: two devices go offline, both sell the last boxes, then reconnect.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { App } from "./App.tsx";
import { createDemo } from "./demo.ts";

function storage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

async function sell(user: ReturnType<typeof userEvent.setup>, panel: HTMLElement, product: RegExp, qty: string) {
  const row = within(panel).getByText(product).closest("tr")!;
  await user.click(within(row).getByRole("button", { name: "Record" }));
  const form = within(panel).getByRole("form", { name: /Record a movement/ });
  await user.clear(within(form).getByLabelText("Quantity"));
  await user.type(within(form).getByLabelText("Quantity"), qty);
  await user.click(within(form).getByRole("button", { name: "Save" }));
}

describe("StockPilot demo UI", () => {
  it("downloads the catalogue on both devices", async () => {
    render(<App world={createDemo(storage())} autoSyncMs={0} />);
    const panels = screen.getAllByRole("region").filter((r) => /tablet|phone/.test(r.getAttribute("aria-label") ?? ""));
    expect(panels).toHaveLength(2);
    for (const p of panels) expect(await within(p).findByText("Olive oil 1 L")).toBeInTheDocument();
  });

  it("queues offline sales and flags the one the server cannot accept", async () => {
    const user = userEvent.setup();
    const s = storage();
    render(<App world={createDemo(s)} autoSyncMs={0} />);
    const tablet = screen.getByRole("region", { name: "Warehouse tablet" });
    const phone = screen.getByRole("region", { name: "Shop phone" });
    await within(tablet).findByText(/Deglet Nour dates/);
    await within(phone).findByText(/Deglet Nour dates/);

    await user.click(within(tablet).getByRole("switch"));
    await user.click(within(phone).getByRole("switch"));
    await sell(user, tablet, /Deglet Nour dates/, "6");
    await sell(user, phone, /Deglet Nour dates/, "6");
    expect(within(tablet).getByText(/waiting to sync/)).toBeInTheDocument();
    expect(within(phone).getByText(/Deglet Nour dates/).closest("tr")!.querySelector(".num strong")).toHaveTextContent(/^3$/);

    // Local validation still applies offline: 3 left on this device.
    await sell(user, phone, /Deglet Nour dates/, "4");
    expect(within(phone).getByRole("alert")).toHaveTextContent("Only 3 in stock.");
    await user.click(within(phone).getByRole("button", { name: "Cancel" }));

    await user.click(within(tablet).getByRole("switch"));
    await waitFor(() => expect(within(tablet).queryByText(/waiting to sync/)).toBeNull());
    await user.click(within(phone).getByRole("switch"));
    const alert = await within(phone).findByRole("alert");
    expect(alert).toHaveTextContent("Not accepted by the server");
    expect(alert).toHaveTextContent("Only 3 in stock.");

    const server = screen.getByRole("region", { name: "Server" });
    expect(within(server).getByText(/Deglet Nour dates/).parentElement).toHaveTextContent("3");
    // The demo server state was saved, so a reload keeps it.
    expect(s.m.get("stockpilot-demo-server")).toContain("warehouse-tablet");
  });
});
