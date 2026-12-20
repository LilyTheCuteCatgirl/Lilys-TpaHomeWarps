// BP/scripts/commands/managehomes.js

import { CommandPermissionLevel, CustomCommandParamType, Player } from "@minecraft/server";
import { ActionFormData, MessageFormData, ModalFormData } from "@minecraft/server-ui";
import { getAllSavedPlayerNameEntries } from "../nameDatabase.js";
import {
    cleanName,
    failure,
    getCommandPlayer,
    loadObject,
    normalizeKey,
    runNextTick,
    saveObject,
    success,
    teleportToRecord,
} from "./shared.js";

const HOMES_PROPERTY = "lilywaypoints:homes";

// ============================================================
// Permission
// ============================================================

// Match the registered command level even if permissions change while a form is open.
function isHomesAdmin(player) {
    try {
        return player instanceof Player && player.isValid && player.commandPermissionLevel >= CommandPermissionLevel.GameDirectors;
    } catch {
        // Bedrock can invalidate a player between opening and submitting a form.
        return false;
    }
}

// ============================================================
// Homes database
// ============================================================

function getAllHomes() {
    return loadObject(HOMES_PROPERTY, {});
}

function getHomesByIdentityId(identityId) {
    const allHomes = getAllHomes();

    return allHomes[String(identityId)] ?? {};
}

function getSortedHomesByIdentityId(identityId) {
    return Object.values(getHomesByIdentityId(identityId)).sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")));
}

// ============================================================
// Player lookup
// ============================================================

function findSavedPlayerByExactName(nameRaw) {
    const name = cleanName(nameRaw, 64);

    if (!name) {
        return {
            ok: false,
            error: "Enter an exact player name.",
        };
    }

    const lowerName = name.toLowerCase();

    const entries = getAllSavedPlayerNameEntries();

    const matches = entries.filter((entry) => String(entry.name ?? "").toLowerCase() === lowerName);

    if (matches.length === 0) {
        return {
            ok: false,
            error: `No saved player named "${name}" was found. ` + "Make sure the name is exact.",
        };
    }

    /*
     * Normally one name should equal one saved identity.
     *
     * If multiple saved identities somehow have the same name,
     * prefer one that actually has homes.
     */
    if (matches.length > 1) {
        const allHomes = getAllHomes();

        const matchesWithHomes = matches.filter((entry) => Object.keys(allHomes[String(entry.identityId)] ?? {}).length > 0);

        if (matchesWithHomes.length === 1) {
            return {
                ok: true,
                identityId: String(matchesWithHomes[0].identityId),
                playerName: matchesWithHomes[0].name,
            };
        }

        return {
            ok: false,
            error: `More than one saved identity uses the name "${name}".`,
        };
    }

    return {
        ok: true,
        identityId: String(matches[0].identityId),
        playerName: matches[0].name,
    };
}

// ============================================================
// Formatting
// ============================================================

function shortDimensionName(dimensionId) {
    switch (dimensionId) {
        case "minecraft:overworld":
            return "Overworld";

        case "minecraft:nether":
            return "Nether";

        case "minecraft:the_end":
            return "The End";

        default:
            return String(dimensionId ?? "Unknown").replace("minecraft:", "");
    }
}

function homeLocationText(home) {
    const x = Math.floor(Number(home.x));
    const y = Math.floor(Number(home.y));
    const z = Math.floor(Number(home.z));

    return `${x}, ${y}, ${z} - ` + `${shortDimensionName(home.dimension)}`;
}

// ============================================================
// Main homes menu
// ============================================================

async function openManageHomesMenu(admin, targetIdentityId, targetName) {
    if (!isHomesAdmin(admin)) return;

    const homes = getSortedHomesByIdentityId(targetIdentityId);

    if (homes.length === 0) {
        const response = await new MessageFormData()
            .title("§l§cNo Homes")
            .body(`§l${targetName} §7does not have any saved homes.`)
            .button1("Refresh")
            .button2("Close")
            .show(admin);

        if (!response.canceled && response.selection === 0) {
            return openManageHomesMenu(admin, targetIdentityId, targetName);
        }

        return;
    }

    const form = new ActionFormData()
        .title("§l§dManage Homes")
        .body(`§7Player: §l${targetName}\n` + `§7Homes: §l${homes.length}\n\n` + "§7Select a home to manage it.");

    for (const home of homes) {
        form.button(`§l${home.name}\n` + `§r§7${homeLocationText(home)}`);
    }

    const response = await form.show(admin);

    if (response.canceled || !isHomesAdmin(admin)) return;

    const selectedHome = homes[response.selection];

    if (!selectedHome) return;

    const homeKey = normalizeKey(selectedHome.name);

    return openHomeActions(admin, targetIdentityId, targetName, homeKey);
}

// ============================================================
// Home actions menu
// ============================================================

async function openHomeActions(admin, targetIdentityId, targetName, homeKey) {
    /*
     * Reload the homes every time the UI opens.
     *
     * This prevents us from editing stale data if something
     * changed after the previous menu opened.
     */
    const homes = getHomesByIdentityId(targetIdentityId);

    const home = homes[homeKey];

    if (!home) {
        admin.sendMessage("§cThat home no longer exists.");

        return openManageHomesMenu(admin, targetIdentityId, targetName);
    }

    const form = new ActionFormData()
        .title(`§l§d${home.name}`)
        .body(
            `§7Owner: §l${targetName}\n\n` +
                "§7Coordinates:\n" +
                `§l${Math.floor(Number(home.x))}, ` +
                `${Math.floor(Number(home.y))}, ` +
                `${Math.floor(Number(home.z))}\n\n` +
                "§7Dimension:\n" +
                `§l${shortDimensionName(home.dimension)}\n\n` +
                "§7Choose an action.",
        )

        .button("§l§aTeleport\n" + "§r§7Teleport to this home")

        .button("§l§eRename\n" + "§r§7Rename this home")

        .button("§l§cRemove\n" + "§r§7Permanently delete this home")

        .button("§l§7Back\n" + "§r§7Return to the homes list");

    const response = await form.show(admin);

    if (response.canceled || !isHomesAdmin(admin)) return;

    switch (response.selection) {
        case 0:
            return teleportAdminToHome(admin, targetIdentityId, targetName, homeKey);

        case 1:
            return openRenameHomeMenu(admin, targetIdentityId, targetName, homeKey);

        case 2:
            return openRemoveHomeMenu(admin, targetIdentityId, targetName, homeKey);

        case 3:
            return openManageHomesMenu(admin, targetIdentityId, targetName);
    }
}

// ============================================================
// Teleport
// ============================================================

async function teleportAdminToHome(admin, targetIdentityId, targetName, homeKey) {
    const homes = getHomesByIdentityId(targetIdentityId);

    const home = homes[homeKey];

    if (!home) {
        admin.sendMessage("§cThat home no longer exists.");

        return;
    }

    try {
        teleportToRecord(admin, home);

        admin.sendMessage(`§aTeleported to §l${targetName}§a's home ` + `§e${home.name}§a.`);
    } catch (error) {
        console.error(`[Lily Waypoints] Failed to teleport admin to home: ${error}`);

        admin.sendMessage("§cCould not teleport to that home.");
    }
}

// ============================================================
// Rename
// ============================================================

async function openRenameHomeMenu(admin, targetIdentityId, targetName, oldHomeKey) {
    if (!isHomesAdmin(admin)) return;

    const homes = getHomesByIdentityId(targetIdentityId);

    const home = homes[oldHomeKey];

    if (!home) {
        admin.sendMessage("§cThat home no longer exists.");

        return openManageHomesMenu(admin, targetIdentityId, targetName);
    }

    const response = await new ModalFormData()
        .title("§l§eRename Home")
        .textField("New home name", "Enter a new home name", {
            defaultValue: String(home.name ?? ""),
        })
        .submitButton("Rename")
        .show(admin);

    if (!isHomesAdmin(admin)) return;

    if (response.canceled) {
        return openHomeActions(admin, targetIdentityId, targetName, oldHomeKey);
    }

    const newName = cleanName(response.formValues?.[0], 32);

    if (!newName) {
        admin.sendMessage("§cThe home name cannot be empty.");

        return openHomeActions(admin, targetIdentityId, targetName, oldHomeKey);
    }

    const newHomeKey = normalizeKey(newName);

    const allHomes = getAllHomes();

    const playerHomes = allHomes[String(targetIdentityId)] ?? {};

    const currentHome = playerHomes[oldHomeKey];

    if (!currentHome) {
        admin.sendMessage("§cThat home no longer exists.");

        return;
    }

    /*
     * Don't allow an admin rename to accidentally overwrite
     * another existing home belonging to the player.
     */
    if (newHomeKey !== oldHomeKey && playerHomes[newHomeKey]) {
        admin.sendMessage(`§c${targetName} already has a home named ` + `§e${newName}§c.`);

        return openHomeActions(admin, targetIdentityId, targetName, oldHomeKey);
    }

    const oldName = currentHome.name;

    const renamedHome = {
        ...currentHome,
        name: newName,
        updatedAt: Date.now(),
    };

    /*
     * If the normalized key didn't change, this could just be
     * capitalization:
     *
     * base -> Base
     */
    if (newHomeKey === oldHomeKey) {
        playerHomes[oldHomeKey] = renamedHome;
    } else {
        delete playerHomes[oldHomeKey];

        playerHomes[newHomeKey] = renamedHome;
    }

    allHomes[String(targetIdentityId)] = playerHomes;

    saveObject(HOMES_PROPERTY, allHomes);

    admin.sendMessage(`§aRenamed §l${targetName}§a's home ` + `§e${oldName} §ato §e${newName}§a.`);

    return openHomeActions(admin, targetIdentityId, targetName, newHomeKey);
}

// ============================================================
// Remove
// ============================================================

async function openRemoveHomeMenu(admin, targetIdentityId, targetName, homeKey) {
    if (!isHomesAdmin(admin)) return;

    const homes = getHomesByIdentityId(targetIdentityId);

    const home = homes[homeKey];

    if (!home) {
        admin.sendMessage("§cThat home no longer exists.");

        return openManageHomesMenu(admin, targetIdentityId, targetName);
    }

    const response = await new MessageFormData()
        .title("§l§cRemove Home?")
        .body(
            "§cThis permanently deletes the home.\n\n" +
                `§7Player: §l${targetName}\n` +
                `§7Home: §l${home.name}\n` +
                `§7Location: §l${homeLocationText(home)}`,
        )
        .button1("§cRemove")
        .button2("§aCancel")
        .show(admin);

    if (!isHomesAdmin(admin)) return;

    /*
     * MessageFormData:
     *
     * selection 0 = button1
     * selection 1 = button2
     */
    if (response.canceled || response.selection !== 0) {
        return openHomeActions(admin, targetIdentityId, targetName, homeKey);
    }

    const allHomes = getAllHomes();

    const playerHomes = allHomes[String(targetIdentityId)] ?? {};

    const currentHome = playerHomes[homeKey];

    if (!currentHome) {
        admin.sendMessage("§cThat home no longer exists.");

        return;
    }

    delete playerHomes[homeKey];

    /*
     * Don't leave an empty player object in the database.
     */
    if (Object.keys(playerHomes).length === 0) {
        delete allHomes[String(targetIdentityId)];
    } else {
        allHomes[String(targetIdentityId)] = playerHomes;
    }

    saveObject(HOMES_PROPERTY, allHomes);

    admin.sendMessage(`§aRemoved §l${targetName}§a's home ` + `§e${currentHome.name}§a.`);

    return openManageHomesMenu(admin, targetIdentityId, targetName);
}

// ============================================================
// Command
// ============================================================

export function registerManageHomesCommands(customCommandRegistry) {
    customCommandRegistry.registerCommand(
        {
            name: "lilywp:managehomes",

            description: "Manage a player's homes using their exact player name.",

            permissionLevel: CommandPermissionLevel.GameDirectors,

            cheatsRequired: false,

            mandatoryParameters: [
                {
                    name: "playerName",
                    type: CustomCommandParamType.String,
                },
            ],
        },

        (origin, playerNameRaw) => {
            const admin = getCommandPlayer(origin);

            if (!admin) {
                return failure("This command can only be used by a player.");
            }

            const target = findSavedPlayerByExactName(playerNameRaw);

            if (!target.ok) {
                return failure(target.error);
            }

            runNextTick(() => {
                openManageHomesMenu(admin, target.identityId, target.playerName).catch((error) => {
                    console.error("[Lily Waypoints] " + `Manage homes UI error: ${error}`);

                    admin.sendMessage("§cAn error occurred while opening the homes menu.");
                });
            });

            return success(`Opening ${target.playerName}'s homes...`);
        },
    );
}
