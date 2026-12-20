// BP/scripts/commands/home.js

import { CommandPermissionLevel, CustomCommandParamType } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import { getAllSavedPlayerNameEntries } from "../nameDatabase.js";
import {
    cleanName,
    failure,
    getCommandPlayer,
    getIdentityId,
    getLegacyScoreboardIdentityId,
    loadObject,
    locationRecord,
    normalizeKey,
    runNextTick,
    saveObject,
    success,
    teleportToRecord,
} from "./shared.js";

const HOMES_PROPERTY = "lilywaypoints:homes";

// Safety compatibility for the brief v2.1 version.
const ACCIDENTAL_V21_HOMES_PROPERTY = "lilywp:homes";

const MAX_HOMES_PER_PLAYER = 10;

let checkedAccidentalV21Homes = false;

// ============================================================
// Homes database
// ============================================================

function getAllHomes() {
    const existingHomes = loadObject(HOMES_PROPERTY, {});

    /*
     * Compatibility safety net:
     *
     * v2.1 briefly used lilywp:homes by mistake.
     *
     * Anything found there is merged into the original
     * lilywaypoints:homes database without overwriting
     * existing server homes.
     */
    if (!checkedAccidentalV21Homes) {
        checkedAccidentalV21Homes = true;

        const accidentalHomes = loadObject(ACCIDENTAL_V21_HOMES_PROPERTY, {});

        let changed = false;

        for (const [identityId, playerHomes] of Object.entries(accidentalHomes)) {
            if (!playerHomes || typeof playerHomes !== "object" || Array.isArray(playerHomes)) {
                continue;
            }

            const destination = existingHomes[identityId] ?? {};

            for (const [homeKey, home] of Object.entries(playerHomes)) {
                if (!(homeKey in destination)) {
                    destination[homeKey] = home;
                    changed = true;
                }
            }

            existingHomes[identityId] = destination;
        }

        if (changed) {
            saveObject(HOMES_PROPERTY, existingHomes);
        }
    }

    return existingHomes;
}

function mergeHomeRecords(destination, source) {
    let changed = false;

    for (const [homeKey, home] of Object.entries(source ?? {})) {
        if (homeKey in destination) continue;
        destination[homeKey] = home;
        changed = true;
    }

    return changed;
}

function migrateLegacyHomesForPlayer(player, allHomes) {
    const stableId = getIdentityId(player);
    if (!stableId) return null;

    const destination = { ...(allHomes[stableId] ?? {}) };
    const legacyKeys = new Set();

    // Best match: the old scoreboard identity used by previous releases.
    const legacyScoreboardId = getLegacyScoreboardIdentityId(player);
    if (legacyScoreboardId && legacyScoreboardId !== stableId && allHomes[legacyScoreboardId]) {
        legacyKeys.add(legacyScoreboardId);
    }

    // Fallback for worlds where scoreboardIdentity still cannot be exposed:
    // use the old name database only when it identifies exactly one home owner.
    const lowerName = String(player.name ?? "").toLocaleLowerCase();
    const nameMatches = getAllSavedPlayerNameEntries()
        .filter(
            (entry) =>
                String(entry.name ?? "").toLocaleLowerCase() === lowerName &&
                String(entry.identityId) !== stableId &&
                allHomes[String(entry.identityId)],
        )
        .map((entry) => String(entry.identityId));

    const uniqueNameMatches = Array.from(new Set(nameMatches));
    if (uniqueNameMatches.length === 1) {
        legacyKeys.add(uniqueNameMatches[0]);
    }

    let changed = false;

    for (const legacyKey of legacyKeys) {
        if (mergeHomeRecords(destination, allHomes[legacyKey])) {
            changed = true;
        }

        // The data is now safely copied to the stable player.id key.
        delete allHomes[legacyKey];
        changed = true;
    }

    if (Object.keys(destination).length > 0) {
        allHomes[stableId] = destination;
    }

    if (changed) {
        saveObject(HOMES_PROPERTY, allHomes);
    }

    return allHomes[stableId] ?? {};
}

function getPlayerHomes(player, allHomes = getAllHomes()) {
    return migrateLegacyHomesForPlayer(player, allHomes);
}

export function getHomesForPlayer(player) {
    return Object.values(getPlayerHomes(player) ?? {}).sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")));
}

// ============================================================
// /home UI
// ============================================================

async function openHomeMenu(player) {
    const homes = getHomesForPlayer(player);

    /*
     * No homes yet.
     */
    if (homes.length === 0) {
        const form = new ActionFormData()
            .title("§l§dYour Homes")
            .body("§7You do not have any homes yet.\n\n" + "§7Create one with:\n" + "§l/sethome <name>")
            .button("§7Close");

        await form.show(player);

        return;
    }

    /*
     * IMPORTANT:
     *
     * We deliberately DO NOT show:
     *
     * - coordinates
     * - dimension
     * - location
     *
     * Only the home name is displayed.
     *
     * This prevents accidentally leaking base coordinates
     * while recording or streaming.
     */
    const form = new ActionFormData()
        .title("§l§dYour Homes")
        .body(`§7Homes: §l${homes.length}/${MAX_HOMES_PER_PLAYER}\n\n` + "§7Choose a home to teleport.");

    for (const home of homes) {
        form.button(`§l${home.name}`);
    }

    const response = await form.show(player);

    if (response.canceled) {
        return;
    }

    const selectedHome = homes[response.selection];

    if (!selectedHome) {
        return;
    }

    /*
     * Clicking the home instantly teleports.
     *
     * No confirmation screen.
     */
    try {
        teleportToRecord(player, selectedHome);

        player.sendMessage(`§aTeleported to home §e${selectedHome.name}§a.`);
    } catch (error) {
        player.sendMessage(`§cCould not teleport to that home: ${error}`);
    }
}

// ============================================================
// Delete home
// ============================================================

function registerDeleteHomeCommand(registry, commandName) {
    registry.registerCommand(
        {
            name: `lilywp:${commandName}`,

            description: "Delete one of your saved homes.",

            permissionLevel: CommandPermissionLevel.Any,

            cheatsRequired: false,

            mandatoryParameters: [
                {
                    name: "homeName",
                    type: CustomCommandParamType.String,
                },
            ],
        },

        (origin, homeName) => {
            const player = getCommandPlayer(origin);

            if (!player) {
                return failure("This command must be used by a player.");
            }

            const name = cleanName(homeName);

            if (!name) {
                return failure("Home name cannot be empty.");
            }

            runNextTick(() => {
                const identityId = getIdentityId(player);

                if (!identityId) {
                    player.sendMessage("§cCould not load your home data. Please try again.");

                    return;
                }

                const allHomes = getAllHomes();

                const homes = getPlayerHomes(player, allHomes) ?? {};

                const key = normalizeKey(name);

                const home = homes[key];

                if (!home) {
                    player.sendMessage(`§cYou do not have a home named §e${name}§c.`);

                    return;
                }

                delete homes[key];

                if (Object.keys(homes).length === 0) {
                    delete allHomes[identityId];
                } else {
                    allHomes[identityId] = homes;
                }

                saveObject(HOMES_PROPERTY, allHomes);

                player.sendMessage(`§aHome §e${home.name}§a deleted.`);
            });

            return success(`Deleting home "${name}"...`);
        },
    );
}

// ============================================================
// Commands
// ============================================================

export function registerHomeCommands(registry) {
    // ----------------------------------------------------------
    // /sethome <name>
    // ----------------------------------------------------------

    registry.registerCommand(
        {
            name: "lilywp:sethome",

            description: `Save your current position as a home. Maximum: ${MAX_HOMES_PER_PLAYER}.`,

            permissionLevel: CommandPermissionLevel.Any,

            cheatsRequired: false,

            mandatoryParameters: [
                {
                    name: "homeName",
                    type: CustomCommandParamType.String,
                },
            ],
        },

        (origin, homeName) => {
            const player = getCommandPlayer(origin);

            if (!player) {
                return failure("This command must be used by a player.");
            }

            const name = cleanName(homeName);

            if (!name) {
                return failure("Home name cannot be empty.");
            }

            runNextTick(() => {
                const identityId = getIdentityId(player);

                if (!identityId) {
                    player.sendMessage("§cCould not load your home data. Please try again.");

                    return;
                }

                const allHomes = getAllHomes();

                const homes = getPlayerHomes(player, allHomes) ?? {};

                const key = normalizeKey(name);

                /*
                 * Replacing an existing home does NOT count
                 * against the 10-home maximum.
                 */
                if (!homes[key] && Object.keys(homes).length >= MAX_HOMES_PER_PLAYER) {
                    player.sendMessage(`§cYou already have ${MAX_HOMES_PER_PLAYER} homes. ` + "Delete one with §e/delhome <name>§c first.");

                    return;
                }

                homes[key] = {
                    name,
                    ...locationRecord(player),
                    updatedAt: Date.now(),
                };

                allHomes[identityId] = homes;

                saveObject(HOMES_PROPERTY, allHomes);

                player.sendMessage(`§aHome §e${name}§a saved. ` + `§7(${Object.keys(homes).length}/${MAX_HOMES_PER_PLAYER})`);
            });

            return success(`Saving home "${name}"...`);
        },
    );

    // ----------------------------------------------------------
    // /home
    //
    // Opens UI
    //
    // /home <name>
    //
    // Teleports directly
    // ----------------------------------------------------------

    registry.registerCommand(
        {
            name: "lilywp:home",

            description: "Open your homes menu or teleport directly to a home.",

            permissionLevel: CommandPermissionLevel.Any,

            cheatsRequired: false,

            /*
             * IMPORTANT:
             *
             * This is now OPTIONAL instead of mandatory.
             */
            optionalParameters: [
                {
                    name: "homeName",
                    type: CustomCommandParamType.String,
                },
            ],
        },

        (origin, homeName) => {
            const player = getCommandPlayer(origin);

            if (!player) {
                return failure("This command must be used by a player.");
            }

            // ======================================================
            // No name supplied
            //
            // /lilywp:home
            //
            // Open the UI.
            // ======================================================

            if (homeName === undefined || String(homeName).trim().length === 0) {
                runNextTick(() => {
                    openHomeMenu(player).catch((error) => {
                        console.error("[Lily Waypoints] " + `Home UI error: ${error}`);

                        player.sendMessage("§cCould not open the homes menu.");
                    });
                });

                return success("Opening your homes...");
            }

            // ======================================================
            // Name supplied
            //
            // /lilywp:home <name>
            //
            // Teleport directly like before.
            // ======================================================

            const name = cleanName(homeName);

            if (!name) {
                return failure("Home name cannot be empty.");
            }

            runNextTick(() => {
                const homes = getPlayerHomes(player);

                const home = homes?.[normalizeKey(name)];

                if (!home) {
                    player.sendMessage(`§cYou do not have a home named §e${name}§c.`);

                    return;
                }

                try {
                    teleportToRecord(player, home);

                    player.sendMessage(`§aTeleported to home §e${home.name}§a.`);
                } catch (error) {
                    player.sendMessage(`§cCould not teleport to that home: ${error}`);
                }
            });

            return success(`Looking for home "${name}"...`);
        },
    );

    // ----------------------------------------------------------
    // /listhome
    // ----------------------------------------------------------

    registry.registerCommand(
        {
            name: "lilywp:listhome",

            description: "List all of your saved homes.",

            permissionLevel: CommandPermissionLevel.Any,

            cheatsRequired: false,
        },

        (origin) => {
            const player = getCommandPlayer(origin);

            if (!player) {
                return failure("This command must be used by a player.");
            }

            runNextTick(() => {
                const homes = getHomesForPlayer(player);

                if (homes.length === 0) {
                    player.sendMessage("§7You do not have any homes yet. " + "Use §l/sethome <name>§7 to create one.");

                    return;
                }

                const lines = homes.map(
                    (home, index) =>
                        `§e${index + 1}. §l${home.name} ` +
                        `§7- ${home.x}, ${home.y}, ${home.z} ` +
                        `§8(${home.dimension.replace("minecraft:", "")})`,
                );

                player.sendMessage(`§6Your homes §7(${homes.length}/${MAX_HOMES_PER_PLAYER})§r\n` + lines.join("\n"));
            });

            return success("Listing homes...");
        },
    );

    // ----------------------------------------------------------
    // /delhome
    // /removehome
    // ----------------------------------------------------------

    registerDeleteHomeCommand(registry, "delhome");

    registerDeleteHomeCommand(registry, "removehome");
}
