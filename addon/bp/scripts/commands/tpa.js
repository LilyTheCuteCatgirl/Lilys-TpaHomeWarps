import { CommandPermissionLevel, CustomCommandParamType, Player, world } from "@minecraft/server";
import { failure, getCommandPlayer, getIdentityId, loadObject, runNextTick, saveObject, success } from "./shared.js";

const REQUESTS_PROPERTY = "lilywaypoints:tpaRequests";
const REQUEST_TIMEOUT_MS = 3 * 60 * 1000;

function loadRequests() {
    const requests = loadObject(REQUESTS_PROPERTY, {});
    const now = Date.now();
    let changed = false;

    for (const [key, request] of Object.entries(requests)) {
        if (!request || Number(request.expiresAt) <= now) {
            delete requests[key];
            changed = true;
        }
    }

    return { requests, changed };
}

function onlineByIdentityId(identityId) {
    return world.getPlayers().find((player) => getIdentityId(player) === String(identityId));
}

function resolveSinglePlayerTarget(requester, targetArgument) {
    const targets = Array.isArray(targetArgument) ? targetArgument : targetArgument ? [targetArgument] : [];

    const players = targets.filter((target) => target instanceof Player);

    if (players.length === 0) return { error: "Choose one online player from the autocomplete list." };
    if (players.length > 1) return { error: "You can only send a teleport request to one player at a time." };
    if (players[0].id === requester.id) return { error: "You cannot send a teleport request to yourself." };

    return { player: players[0] };
}

function createRequest(requester, target, direction) {
    const requesterId = getIdentityId(requester);
    const targetId = getIdentityId(target);
    if (!requesterId || !targetId) return requester.sendMessage("§cCould not prepare that teleport request. Please try again.");

    const { requests } = loadRequests();
    requests[targetId] = {
        requesterId,
        requesterName: requester.name,
        targetId,
        targetName: target.name,
        direction,
        expiresAt: Date.now() + REQUEST_TIMEOUT_MS,
    };
    saveObject(REQUESTS_PROPERTY, requests);

    const description = direction === "toTarget" ? "wants to teleport to you" : "wants you to teleport to them";

    target.sendMessage(`§e${requester.name} §7${description}. Use §a/tpaccept §7or §c/tpdeny §7within 3 minutes.`);
    requester.sendMessage(`§aTeleport request sent to §e${target.name}§a.`);
}

function registerRequestCommand(registry, name, direction, description) {
    registry.registerCommand(
        {
            name: `lilywp:${name}`,
            description,
            permissionLevel: CommandPermissionLevel.Any,
            cheatsRequired: false,
            mandatoryParameters: [{ name: "target", type: CustomCommandParamType.PlayerSelector }],
        },
        (origin, targetArgument) => {
            const requester = getCommandPlayer(origin);
            if (!requester) return failure("This command must be used by a player.");

            const resolved = resolveSinglePlayerTarget(requester, targetArgument);
            if (!resolved.player) return failure(resolved.error);

            runNextTick(() => createRequest(requester, resolved.player, direction));

            return success(`Sending a teleport request to ${resolved.player.name}…`);
        },
    );
}

export function registerTpaCommands(registry) {
    registerRequestCommand(registry, "tpa", "toTarget", "Ask to teleport to another player.");
    registerRequestCommand(registry, "tpahere", "targetToRequester", "Ask another player to teleport to you.");

    registry.registerCommand(
        {
            name: "lilywp:tpaccept",
            description: "Accept your pending teleport request.",
            permissionLevel: CommandPermissionLevel.Any,
            cheatsRequired: false,
        },
        (origin) => {
            const target = getCommandPlayer(origin);
            if (!target) return failure("This command must be used by a player.");

            runNextTick(() => {
                const targetId = getIdentityId(target);
                const { requests, changed } = loadRequests();
                const request = targetId ? requests[targetId] : null;

                if (!request) {
                    if (changed) saveObject(REQUESTS_PROPERTY, requests);

                    return target.sendMessage("§7You have no active teleport request.");
                }

                delete requests[targetId];
                saveObject(REQUESTS_PROPERTY, requests);

                const requester = onlineByIdentityId(request.requesterId);
                if (!requester) return target.sendMessage("§cThe requesting player is no longer online.");

                try {
                    if (request.direction === "toTarget") {
                        requester.teleport(target.location, { dimension: target.dimension, keepVelocity: false, checkForBlocks: true });
                        requester.sendMessage(`§aTeleported to §e${target.name}§a.`);
                        target.sendMessage(`§aAccepted §e${requester.name}§a's request.`);
                    } else {
                        target.teleport(requester.location, { dimension: requester.dimension, keepVelocity: false, checkForBlocks: true });
                        target.sendMessage(`§aTeleported to §e${requester.name}§a.`);
                        requester.sendMessage(`§e${target.name} §aaccepted your request.`);
                    }
                } catch (error) {
                    target.sendMessage(`§cTeleport failed: ${error}`);
                }
            });

            return success("Accepting request…");
        },
    );

    registry.registerCommand(
        {
            name: "lilywp:tpdeny",
            description: "Deny your pending teleport request.",
            permissionLevel: CommandPermissionLevel.Any,
            cheatsRequired: false,
        },
        (origin) => {
            const target = getCommandPlayer(origin);
            if (!target) return failure("This command must be used by a player.");

            runNextTick(() => {
                const targetId = getIdentityId(target);
                const { requests, changed } = loadRequests();
                const request = targetId ? requests[targetId] : null;

                if (!request) {
                    if (changed) saveObject(REQUESTS_PROPERTY, requests);

                    return target.sendMessage("§7You have no active teleport request.");
                }

                delete requests[targetId];
                saveObject(REQUESTS_PROPERTY, requests);

                const requester = onlineByIdentityId(request.requesterId);
                target.sendMessage("§7Teleport request denied.");
                requester?.sendMessage(`§c${target.name} denied your teleport request.`);
            });

            return success("Denying request…");
        },
    );
}
