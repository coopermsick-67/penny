// Starts the scanner engine inside the program.
const KEY = "pennytool_v6_settings";
const first = !(await chrome.storage.local.get(KEY))[KEY];
if (first) await chrome.storage.local.set({ [KEY]: { settingsVersion: 7, areaMode: "zip", macSync: false, remoteScans: false, autoDownload: false } });
await import("/scanner/background.js");
chrome.__start(first);
// Sends anything a closed program or a lost connection left behind.
setTimeout(async () => { const { siteExport } = await import("/scanner/background.js"); window.pennyscopeApp.call("phonePublish", await siteExport()).catch(() => {}); }, 60000);
