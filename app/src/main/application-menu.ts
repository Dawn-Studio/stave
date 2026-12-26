import { Menu } from "electron"

const PAGES = ["History", "Meetings", "Dictionary"]

export const applicationMenu = (options: { openPage: (page: string) => void; development: boolean }) => Menu.buildFromTemplate([
  {
    role: "appMenu",
    submenu: [
      { role: "about" },
      { type: "separator" },
      { label: "Settings…", accelerator: "Command+,", click: () => options.openPage("settings") },
      { type: "separator" },
      { role: "hide" }, { role: "hideOthers" }, { role: "unhide" },
      { type: "separator" },
      { role: "quit" },
    ],
  },
  { label: "File", submenu: [{ role: "close" }] },
  { role: "editMenu" },
  {
    label: "View",
    submenu: [
      ...PAGES.map((label, index) => ({ label, accelerator: `Command+${index + 1}`, click: () => options.openPage(label.toLowerCase()) })),
      { type: "separator" },
      { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" },
      { type: "separator" },
      { role: "togglefullscreen" },
      ...(options.development ? [{ role: "reload" as const }, { role: "toggleDevTools" as const }] : []),
    ],
  },
  { role: "windowMenu" },
])
