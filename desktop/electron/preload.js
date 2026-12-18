
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("powerPilot", {

    scheduleShutdown: (minutes) =>
        ipcRenderer.invoke("power:schedule-shutdown", minutes),

    scheduleRestart: (minutes) =>
        ipcRenderer.invoke("power:schedule-restart", minutes),

    cancelPowerAction: () =>
        ipcRenderer.invoke("power:cancel-action"),

    sleepPC: () =>
        ipcRenderer.invoke("power:sleep"),

    hibernatePC: () =>
        ipcRenderer.invoke("power:hibernate"),

    getScheduledAction: () =>
        ipcRenderer.invoke("power:get-schedule"),

    connectDevice: (backendUrl, deviceToken) =>
        ipcRenderer.invoke(
            "device:connect",
            { backendUrl, deviceToken }
        ),

    startPairing: (backendUrl) =>
        ipcRenderer.invoke("device:start-pairing", backendUrl),

    checkPairing: () =>
        ipcRenderer.invoke("device:check-pairing"),

    cancelPairing: () =>
        ipcRenderer.invoke("device:cancel-pairing"),

    getDeviceStatus: () =>
        ipcRenderer.invoke("device:get-status"),

    onDeviceStatus: (callback) => {
        const listener = (_event, status) => callback(status);
        ipcRenderer.on("device:status", listener);
        return () => ipcRenderer.removeListener("device:status", listener);
    }
});
