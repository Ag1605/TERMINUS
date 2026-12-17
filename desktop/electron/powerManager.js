
const { execFile } = require("child_process");

// Validate timer duration
function validateMinutes(minutes) {
    if (
        !Number.isInteger(minutes) ||
        minutes < 1 ||
        minutes > 10080
    ) {
        throw new Error("Duration must be between 1 and 10080 minutes");
    }
}

// Helper to execute approved Windows commands
function runCommand(command, args) {
    return new Promise((resolve, reject) => {
        execFile(command, args, (error, stdout, stderr) => {
            if (error) {
                reject(new Error(stderr || error.message));
                return;
            }

            resolve({
                success: true,
                message: "Power action completed successfully"
            });
        });
    });
}

// Schedule shutdown
async function scheduleShutdown(minutes) {
    validateMinutes(minutes);

    const seconds = minutes * 60;

    await runCommand("shutdown.exe", [
        "/s",
        "/t",
        String(seconds)
    ]);

    return {
        success: true,
        action: "shutdown",
        seconds,
        message: `Shutdown scheduled in ${minutes} minutes`
    };
}

// Schedule restart
async function scheduleRestart(minutes) {
    validateMinutes(minutes);

    const seconds = minutes * 60;

    await runCommand("shutdown.exe", [
        "/r",
        "/t",
        String(seconds)
    ]);

    return {
        success: true,
        action: "restart",
        seconds,
        message: `Restart scheduled in ${minutes} minutes`
    };
}

// Cancel pending shutdown or restart
async function cancelPowerAction() {
    await runCommand("shutdown.exe", ["/a"]);

    return {
        success: true,
        message: "Scheduled power action cancelled"
    };
}

// Put Windows into sleep mode
async function sleepPC() {
    if (process.platform !== "win32") {
        throw new Error("Sleep is supported only on Windows");
    }

    // Call Windows SetSuspendState API.
    // FALSE = sleep, not hibernate.
    const script = `
        Add-Type -TypeDefinition '
        using System;
        using System.Runtime.InteropServices;

        public class PowerControl {
            [DllImport("powrprof.dll", SetLastError=true)]
            public static extern bool SetSuspendState(
                bool hibernate,
                bool forceCritical,
                bool disableWakeEvent
            );
        }';

        $result = [PowerControl]::SetSuspendState($false, $false, $false);

        if (-not $result) {
            throw "Windows could not enter sleep mode.";
        }
    `;

    await runCommand("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        script
    ]);

    return {
        success: true,
        action: "sleep",
        message: "Sleep command executed"
    };
}

// Put Windows into hibernate mode
async function hibernatePC() {
    if (process.platform !== "win32") {
        throw new Error("Hibernate is supported only on Windows");
    }

    await runCommand("shutdown.exe", ["/h"]);

    return {
        success: true,
        action: "hibernate",
        message: "Hibernate command executed"
    };
}

module.exports = {
    scheduleShutdown,
    scheduleRestart,
    cancelPowerAction,
    sleepPC,
    hibernatePC
};
