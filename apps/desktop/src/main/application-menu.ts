import type { MenuItemConstructorOptions } from "electron";

export interface ApplicationMenuActions {
  newSession(): void;
  openModelSettings(): void;
  openAccount(): void;
}

function editMenu(): MenuItemConstructorOptions {
  return {
    label: "Edit",
    submenu: [
      { role: "undo" },
      { role: "redo" },
      { type: "separator" },
      { role: "cut" },
      { role: "copy" },
      { role: "paste" },
      { role: "pasteAndMatchStyle" },
      { role: "delete" },
      { role: "selectAll" },
    ],
  };
}

function viewMenu(development: boolean): MenuItemConstructorOptions {
  return {
    label: "View",
    submenu: [
      { role: "resetZoom" },
      { role: "zoomIn" },
      { role: "zoomOut" },
      { type: "separator" },
      { role: "togglefullscreen" },
      ...(development ? [{ role: "toggleDevTools" as const }] : []),
    ],
  };
}

export function applicationMenuTemplate(input: {
  platform: NodeJS.Platform;
  applicationName: string;
  development: boolean;
  actions: ApplicationMenuActions;
}): MenuItemConstructorOptions[] {
  const fileMenu: MenuItemConstructorOptions = {
    label: "File",
    submenu: [
      { label: "New Canvas", accelerator: "CommandOrControl+N", click: input.actions.newSession },
      ...(input.platform === "darwin" ? [] : [
        { type: "separator" as const },
        { label: "Model Settings", accelerator: "CommandOrControl+,", click: input.actions.openModelSettings },
        { label: "Canvas Account", click: input.actions.openAccount },
      ]),
      { type: "separator" },
      { role: "close" },
    ],
  };
  const windowMenu: MenuItemConstructorOptions = {
    label: "Window",
    submenu: input.platform === "darwin"
      ? [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }]
      : [{ role: "minimize" }],
  };
  if (input.platform !== "darwin") return [fileMenu, editMenu(), viewMenu(input.development), windowMenu];

  return [
    {
      label: input.applicationName,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "Settings…", accelerator: "CommandOrControl+,", click: input.actions.openModelSettings },
        { label: "Canvas Account", click: input.actions.openAccount },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    fileMenu,
    editMenu(),
    viewMenu(input.development),
    windowMenu,
  ];
}
