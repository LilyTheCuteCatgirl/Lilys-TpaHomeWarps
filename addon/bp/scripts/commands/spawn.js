import { CommandPermissionLevel } from "@minecraft/server";
import { failure, getCommandPlayer, loadObject, locationRecord, runNextTick, saveObject, success, teleportToRecord } from "./shared.js";

const SPAWN_PROPERTY = "lilywaypoints:spawn";
const SPAWN_RECORD_KEY = "serverSpawn";

function getSpawnRecord() {
    return loadObject(SPAWN_PROPERTY, {})[SPAWN_RECORD_KEY] ?? null;
}

export function registerSpawnCommands(registry) {
    registry.registerCommand(
        {
            name: "lilywp:spawn",
            description: "Teleport to the server spawn.",
            permissionLevel: CommandPermissionLevel.Any,
            cheatsRequired: false,
        },
        (origin) => {
            const player = getCommandPlayer(origin);
            if (!player) return failure("This command can only be used by a player.");

            runNextTick(() => {
                const spawn = getSpawnRecord();

                if (!spawn) {
                    player.sendMessage("§cThe server spawn has not been set yet.");

                    return;
                }

                try {
                    teleportToRecord(player, spawn);
                    player.sendMessage("§aTeleported to server spawn.");
                } catch {
                    player.sendMessage("§cCould not teleport to server spawn.");
                }
            });

            return success("Teleporting to spawn...");
        },
    );

    registry.registerCommand(
        {
            name: "lilywp:placespawn",
            description: "Set the server spawn teleport location.",
            permissionLevel: CommandPermissionLevel.GameDirectors,
            cheatsRequired: false,
        },
        (origin) => {
            const player = getCommandPlayer(origin);
            if (!player) return failure("This command can only be used by an operator player.");

            runNextTick(() => {
                const spawn = {
                    ...locationRecord(player),
                    updatedAt: Date.now(),
                    updatedBy: player.name,
                };

                saveObject(SPAWN_PROPERTY, { [SPAWN_RECORD_KEY]: spawn });
                player.sendMessage("§aServer spawn updated.");
            });

            return success("Updating server spawn...");
        },
    );
}
