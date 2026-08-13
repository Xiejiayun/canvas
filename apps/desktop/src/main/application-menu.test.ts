import { describe, expect, it, vi } from "vitest";

import { applicationMenuTemplate } from "./application-menu";

function actions() {
  return { newSession: vi.fn(), openModelSettings: vi.fn(), openAccount: vi.fn() };
}

function submenu(item: ReturnType<typeof applicationMenuTemplate>[number]) {
  if (!Array.isArray(item.submenu)) throw new Error("Expected menu submenu array.");
  return item.submenu;
}

describe("applicationMenuTemplate", () => {
  it("keeps Windows settings in File and standard editing roles", () => {
    const callbacks = actions();
    const menu = applicationMenuTemplate({ platform: "win32", applicationName: "Canvas", development: false, actions: callbacks });

    expect(menu.map((item) => item.label)).toEqual(["File", "Edit", "View", "Window"]);
    const file = submenu(menu[0]!);
    expect(file.find((item) => item.label === "New Canvas")?.accelerator).toBe("CommandOrControl+N");
    expect(file.find((item) => item.label === "Model Settings")?.accelerator).toBe("CommandOrControl+,");
    file.find((item) => item.label === "Canvas Account")?.click?.({} as never, {} as never, {} as never);
    expect(callbacks.openAccount).toHaveBeenCalledOnce();
  });

  it("uses the canonical macOS application and Window menus", () => {
    const menu = applicationMenuTemplate({ platform: "darwin", applicationName: "Canvas", development: false, actions: actions() });

    expect(menu.map((item) => item.label)).toEqual(["Canvas", "File", "Edit", "View", "Window"]);
    const application = submenu(menu[0]!);
    expect(application[0]).toMatchObject({ role: "about" });
    expect(application.find((item) => item.label === "Settings…")?.accelerator).toBe("CommandOrControl+,");
    expect(application.at(-1)).toMatchObject({ role: "quit" });
    expect(submenu(menu.at(-1)!).map((item) => item.role).filter(Boolean)).toEqual(["minimize", "zoom", "front"]);
  });

  it("exposes developer tools only in development builds", () => {
    const menu = applicationMenuTemplate({ platform: "darwin", applicationName: "Canvas", development: true, actions: actions() });
    const view = menu.find((item) => item.label === "View");
    expect(submenu(view!).some((item) => item.role === "toggleDevTools")).toBe(true);
  });
});
