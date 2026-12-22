// @vitest-environment jsdom
// UI tests: the real app, with the in-browser demo server (the same SyncEngine and AuthService as the
// Node server), driven the way a person would use it.
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "./App.tsx";

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, "", "/");
});
afterEach(cleanup);

function go(path: string) {
  history.replaceState(null, "", "#" + path);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

const ACCOUNT = { admin: "Administrator", manager: "Stock manager", clerk: "Stock clerk" } as const;

async function signIn(who: keyof typeof ACCOUNT) {
  const user = userEvent.setup();
  render(<App />);
  go("/login");
  await user.click(await screen.findByRole("button", { name: `Use the ${ACCOUNT[who]} account` }));
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("heading", { level: 1, name: /^Good (morning|afternoon|evening)/ });
  return user;
}

const synced = () => screen.findByRole("link", { name: /Synced/ }, { timeout: 3000 });
const stockCell = (name: string) => {
  const row = screen.getByRole("link", { name }).closest("tr")!;
  return within(row).getAllByRole("cell")[2]!.textContent;
};

describe("StockPilot app", () => {
  it("shows the landing page with honest limits, and refuses a wrong password", async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Stock you can trust");
    expect(screen.getByText(/not machine learning/)).toBeInTheDocument();
    go("/login");
    await user.type(await screen.findByLabelText("E-mail"), "manager@stockpilot.demo");
    await user.type(screen.getByLabelText("Password"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("E-mail or password is incorrect.");
  });

  it("lets a clerk record a sale, which syncs and lowers the stock", async () => {
    const user = await signIn("clerk");
    await synced();
    go("/app/products");
    await user.type(await screen.findByLabelText("Search"), "biscuits");
    const before = Number(stockCell("Butter biscuits 300 g")!.replace(/\D/g, ""));
    await user.click(screen.getByRole("link", { name: "Butter biscuits 300 g" }));
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument(); // clerks cannot edit products
    expect(screen.queryByRole("button", { name: "Correction" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sale" }));
    const dialog = screen.getByRole("dialog", { name: "Record stock" });
    await user.selectOptions(within(dialog).getByLabelText("Location"), "City shop");
    await user.clear(within(dialog).getByLabelText("Quantity"));
    await user.type(within(dialog).getByLabelText("Quantity"), "3");
    await user.click(within(dialog).getByRole("button", { name: "Record sale" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Sale saved.");
    await synced();
    expect(screen.getByText(/in total/).parentElement).toHaveTextContent(String(before - 3));
  });

  it("keeps working offline and refuses a sale larger than the stock on hand", async () => {
    const user = await signIn("clerk");
    await synced();
    await user.click(screen.getByRole("switch", { name: /Online/ }));
    go("/app/products/prod-009");
    await user.click(await screen.findByRole("button", { name: "Sale" }));
    const dialog = screen.getByRole("dialog", { name: "Record stock" });
    await user.selectOptions(within(dialog).getByLabelText("Location"), "City shop");
    await user.clear(within(dialog).getByLabelText("Quantity"));
    await user.type(within(dialog).getByLabelText("Quantity"), "5000");
    await user.click(within(dialog).getByRole("button", { name: "Record sale" }));
    expect(await within(dialog).findByText(/Only \d+ in stock/)).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText("Quantity"));
    await user.type(within(dialog).getByLabelText("Quantity"), "2");
    await user.click(within(dialog).getByRole("button", { name: "Record sale" }));
    expect(await screen.findByRole("link", { name: /Offline · 1 waiting/ })).toBeInTheDocument();
    expect(screen.getAllByText("Not synced").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("switch", { name: /Offline/ }));
    await synced();
    expect(screen.queryByText("Not synced")).not.toBeInTheDocument();
  });

  it("says so when a requested sync fails, and shows the refusal reason from the server", async () => {
    const user = await signIn("manager");
    await synced();
    await user.click(screen.getByRole("switch", { name: /Online/ }));
    go("/app/sync");
    await user.click(await screen.findByRole("button", { name: "Sync now" }));
    expect(await screen.findByText("No connection to the server.")).toBeInTheDocument();
    expect(screen.queryByText(/synced\.$/)).not.toBeInTheDocument();
    // Two devices oversell offline: the refusal is listed with the server's reason, not hidden.
    await user.click(screen.getByRole("switch", { name: /Offline/ }));
    await synced();
    await user.click(screen.getByRole("button", { name: "Download data to this device" }));
    expect(await screen.findByText("Shop till: data downloaded.")).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "This device network" }));
    await user.click(screen.getByRole("switch", { name: "Shop till network" }));
    const sell = screen.getAllByRole("button", { name: "Sell" });
    await user.click(sell[1]!);
    await user.click(sell[0]!);
    await user.click(screen.getByRole("switch", { name: "Shop till network" }));
    await waitFor(() => expect(screen.getByTestId("lab-till-stock").textContent).toBe("9"));
    await user.click(screen.getByRole("switch", { name: "This device network" }));
    expect((await screen.findAllByText(/Only 9 in stock\./)).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByTestId("lab-me-stock").textContent).toBe("9"));
  });

  it("finds a product by barcode on the Scan page and sells one", async () => {
    const user = await signIn("clerk");
    await synced();
    go("/app/scan");
    await user.type(await screen.findByLabelText("Barcode or SKU"), "2000000000091{Enter}");
    expect(await screen.findByRole("heading", { name: "Butter biscuits 300 g" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sell 1" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Sold 1 × Butter biscuits 300 g.");
    await user.type(screen.getByLabelText("Barcode or SKU"), "1234{Enter}");
    expect(await screen.findByText(/No product with code/)).toBeInTheDocument();
  });

  it("lets a manager create a product, rejecting an invalid barcode first", async () => {
    const user = await signIn("manager");
    go("/app/products");
    await user.click(await screen.findByRole("button", { name: "New product" }));
    const dialog = screen.getByRole("dialog", { name: "New product" });
    await user.type(within(dialog).getByLabelText("Name"), "Sparkling water 1 L");
    await user.type(within(dialog).getByLabelText(/SKU/), "SPK-1L");
    await user.type(within(dialog).getByLabelText(/Barcode/), "2000000000099");
    await user.click(within(dialog).getByRole("button", { name: "Create product" }));
    expect(await within(dialog).findByText(/check digit/i)).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText(/Barcode/));
    await user.click(within(dialog).getByRole("button", { name: "Create product" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Sparkling water 1 L" })).toBeInTheDocument();
    await synced();
  });

  it("turns a reorder suggestion into a purchase order, places it and receives it into stock", async () => {
    const user = await signIn("manager");
    await synced();
    go("/app/reorder");
    const card = (await screen.findByRole("heading", { name: "Draft orders from these suggestions" })).closest("section")!;
    const row = within(card).getByText("Blue Coast Beverages (demo)").closest("li")!;
    await user.click(within(row).getByRole("button", { name: "Create draft" }));
    expect(await screen.findByRole("heading", { level: 1, name: /New order|PO-\d{4}/ })).toBeInTheDocument();
    await synced();
    await user.click(screen.getByRole("button", { name: "Place order" }));
    await user.click(within(screen.getByRole("dialog", { name: "Place this order?" })).getByRole("button", { name: "Place order" }));
    await user.click(await screen.findByRole("button", { name: "Receive goods" }));
    await user.click(within(screen.getByRole("dialog", { name: "Receive these goods?" })).getByRole("button", { name: "Receive goods" }));
    await synced();
    await waitFor(() => expect(screen.getAllByText("Received").length).toBeGreaterThan(0));
    go("/app/products/prod-010");
    expect((await screen.findByText(/in total/)).parentElement!.textContent).toMatch(/^[1-9]\d* box in total/);
    expect(screen.getByText("In stock")).toBeInTheDocument();
  });

  it("lets only an administrator manage users, and warns before signing out with unsynced changes", async () => {
    const user = await signIn("admin");
    go("/app/settings");
    await user.click(await screen.findByRole("button", { name: "New user" }));
    const dialog = screen.getByRole("dialog", { name: "New user" });
    await user.type(within(dialog).getByLabelText("Name"), "Sami Gharbi");
    await user.type(within(dialog).getByLabelText("E-mail"), "sami@stockpilot.demo");
    await user.type(within(dialog).getByLabelText("Password"), "short");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText(/at least 10 characters/)).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText("Password"));
    await user.type(within(dialog).getByLabelText("Password"), "a-long-demo-password");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Sami Gharbi")).toBeInTheDocument();

    await user.click(screen.getByRole("switch", { name: /Online/ }));
    go("/app/scan");
    await user.type(await screen.findByLabelText("Barcode or SKU"), "BIS-300{Enter}");
    await user.click(await screen.findByRole("button", { name: "Sell 1" }));
    go("/app/settings");
    await user.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(screen.getByRole("dialog", { name: "Changes not yet synced" })).toHaveTextContent("1 change is saved on this device");
  });

  it("hides administration from a clerk", async () => {
    await signIn("clerk");
    go("/app/settings");
    expect(await screen.findByRole("heading", { name: "Locations" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Users" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New location" })).not.toBeInTheDocument();
  });
});
