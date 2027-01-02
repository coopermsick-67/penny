const { contextBridge, ipcRenderer } = require("electron");
if (location.protocol === "pennyscope:") contextBridge.exposeInMainWorld("pennyscopeHost", {
  call: (method, arg) => ipcRenderer.invoke("pennyscope", method, arg),
  onNotificationClick: fn => ipcRenderer.on("notification-click", (e, id) => fn(id))
});
