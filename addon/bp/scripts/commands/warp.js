// BP/scripts/commands/warp.js

import { CommandPermissionLevel, CustomCommandParamType } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import {
    cleanName,
    failure,
    getCommandPlayer,
    loadObject,
    locationRecord,
    normalizeKey,
    runNextTick,
    saveObject,
    success,
    teleportToRecord,
} from "./shared.js";

const WARPS_PROPERTY = "lilywaypoints:warps";

// ============================================================
// Warp database
// ============================================================

function getWarpsObject() {
    return loadObject(WARPS_PROPERTY, {});
}

export function getAllWarps() {
    return Object.values(getWarpsObject()).sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")));
}

// ============================================================
// /warp UI
// ============================================================

async function openWarpMenu(player) {
    const warps = getAllWarps();

    // ==========================================================
    // No warps
    // ==========================================================

    if (warps.length === 0) {
        const form = new ActionFormData().title("§l§dWarps").body("§7There are no public warps yet.").button("§7Close");

        await form.show(player);

        return;
    }

    // ==========================================================
    // Warp selection
    //
    // IMPORTANT:
    //
    // Only the warp name is shown.
    //
    // No:
    //
    // - coordinates
    // - dimension
    // - creator
    // - location info
    //
    // This makes it safe for videos and streams.
    // ==========================================================

    const form = new ActionFormData().title("§l§dWarps").body(`§7Available warps: §l${warps.length}\n\n` + "§7Choose a warp to teleport.");

    for (const warp of warps) {
        form.button(`§l${warp.name}`);
    }

    const response = await form.show(player);

    if (response.canceled) {
        return;
    }

    const selectedWarp = warps[response.selection];

    if (!selectedWarp) {
        return;
    }

    // ==========================================================
    // Instantly teleport when clicked
    // ==========================================================

    try {
        teleportToRecord(player, selectedWarp);

        player.sendMessage(`§aTeleported to warp §e${selectedWarp.name}§a.`);
    } catch (error) {
        player.sendMessage(`§cCould not teleport to that warp: ${error}`);
    }
}

// ============================================================
// Commands
// ============================================================

export function registerWarpCommands(registry) {
    // ----------------------------------------------------------
    // /warp
    //
    // Opens the warp UI.
    //
    //
    // /warp <name>
    //
    // Teleports directly to the named warp.
    // ----------------------------------------------------------

    registry.registerCommand(
        {
            name: "lilywp:warp",

            description: "Open the warp menu or teleport directly to a public warp.",

            permissionLevel: CommandPermissionLevel.Any,

            cheatsRequired: false,

            /*
             * Optional so both of these work:
             *
             * /lilywp:warp
             *
             * /lilywp:warp Shop
             */
            optionalParameters: [
                {
                    name: "warpName",
                    type: CustomCommandParamType.String,
                },
            ],
        },

        (origin, warpName) => {
            const player = getCommandPlayer(origin);

            if (!player) {
                return failure("This command must be used by a player.");
            }

            // ======================================================
            // No warp name
            //
            // /lilywp:warp
            //
            // Open the UI.
            // ======================================================

            if (warpName === undefined || String(warpName).trim().length === 0) {
                runNextTick(() => {
                    openWarpMenu(player).catch((error) => {
                        console.error("[Lily Waypoints] " + `Warp UI error: ${error}`);

                        player.sendMessage("§cCould not open the warps menu.");
                    });
                });

                return success("Opening warps...");
            }

            // ======================================================
            // Warp name supplied
            //
            // /lilywp:warp <name>
            //
            // Teleport directly.
            // ======================================================

            const name = cleanName(warpName);

            if (!name) {
                return failure("Warp name cannot be empty.");
            }

            runNextTick(() => {
                const warps = getWarpsObject();

                const warp = warps[normalizeKey(name)];

                if (!warp) {
                    player.sendMessage(`§cWarp §e${name}§c does not exist.`);

                    return;
                }

                try {
                    teleportToRecord(player, warp);

                    player.sendMessage(`§aTeleported to warp §e${warp.name}§a.`);
                } catch (error) {
                    player.sendMessage(`§cCould not teleport to that warp: ${error}`);
                }
            });

            return success(`Looking for warp "${name}"...`);
        },
    );

    // ----------------------------------------------------------
    // /listwarp
    // ----------------------------------------------------------

    registry.registerCommand(
        {
            name: "lilywp:listwarp",

            description: "List all public warps.",

            permissionLevel: CommandPermissionLevel.Any,

            cheatsRequired: false,
        },

        (origin) => {
            const player = getCommandPlayer(origin);

            if (!player) {
                return failure("This command must be used by a player.");
            }

            runNextTick(() => {
                const warps = getAllWarps();

                if (warps.length === 0) {
                    player.sendMessage("§7There are no public warps yet.");

                    return;
                }

                const lines = warps.map((warp, index) => `§e${index + 1}. §l${warp.name}`);

                /*
                 * Only names are displayed.
                 *
                 * No coordinates here either.
                 */
                player.sendMessage(`§6Public Warps §7(${warps.length})§r\n` + lines.join("\n"));
            });

            return success("Listing warps...");
        },
    );

    // ----------------------------------------------------------
    // /addwarp <name>
    // ----------------------------------------------------------

    registry.registerCommand(
        {
            name: "lilywp:addwarp",

            description: "Create or replace a public warp at your position.",

            permissionLevel: CommandPermissionLevel.GameDirectors,

            cheatsRequired: false,

            mandatoryParameters: [
                {
                    name: "warpName",
                    type: CustomCommandParamType.String,
                },
            ],
        },

        (origin, warpName) => {
            const player = getCommandPlayer(origin);

            if (!player) {
                return failure("This command must be used by a player.");
            }

            const name = cleanName(warpName);

            if (!name) {
                return failure("Warp name cannot be empty.");
            }

            runNextTick(() => {
                const warps = getWarpsObject();

                warps[normalizeKey(name)] = {
                    name,

                    ...locationRecord(player),

                    updatedAt: Date.now(),

                    createdBy: player.name,
                };

                saveObject(WARPS_PROPERTY, warps);

                player.sendMessage(`§aWarp §e${name}§a saved.`);
            });

            return success(`Saving warp "${name}"...`);
        },
    );

    // ----------------------------------------------------------
    // /removewarp <name>
    // ----------------------------------------------------------

    registry.registerCommand(
        {
            name: "lilywp:removewarp",

            description: "Delete a public warp.",

            permissionLevel: CommandPermissionLevel.GameDirectors,

            cheatsRequired: false,

            mandatoryParameters: [
                {
                    name: "warpName",
                    type: CustomCommandParamType.String,
                },
            ],
        },

        (origin, warpName) => {
            const player = getCommandPlayer(origin);

            if (!player) {
                return failure("This command must be used by a player.");
            }

            const name = cleanName(warpName);

            if (!name) {
                return failure("Warp name cannot be empty.");
            }

            runNextTick(() => {
                const warps = getWarpsObject();

                const key = normalizeKey(name);

                const warp = warps[key];

                if (!warp) {
                    player.sendMessage(`§cWarp §e${name}§c does not exist.`);

                    return;
                }

                delete warps[key];

                saveObject(WARPS_PROPERTY, warps);

                player.sendMessage(`§aWarp §e${warp.name}§a removed.`);
            });

            return success(`Removing warp "${name}"...`);
        },
    );
}
