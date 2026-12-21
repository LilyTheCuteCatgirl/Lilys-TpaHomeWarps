import { CustomCommandStatus, Player, system, world } from "@minecraft/server";
import { saveChunkedObject } from "../chunkStorage.js";

const LEGACY_IDENTITY_OBJECTIVE = "lilywp_identity";

export function success(message) {
    return { status: CustomCommandStatus.Success, message };
}

export function failure(message) {
    return { status: CustomCommandStatus.Failure, message };
}

export function getCommandPlayer(origin) {
    return origin?.sourceEntity instanceof Player ? origin.sourceEntity : null;
}

export function runNextTick(callback) {
    system.run(() => {
        try {
            const result = callback();
            if (result && typeof result.catch === "function") {
                result.catch((error) => console.error(`[Lilys Tpa Warps & Homes] ${error}`));
            }
        } catch (error) {
            console.error(`[Lilys Tpa Warps & Homes] ${error}`);
        }
    });
}

export function cleanName(value, maxLength = 32) {
    return String(value ?? "")
        .trim()
        .replace(/[\n\r\t\u0000-\u001F§|]/g, "")
        .slice(0, maxLength);
}

export function normalizeKey(value) {
    return cleanName(value).toLocaleLowerCase();
}

/*
 * Canonical player key for v2.
 *
 * Entity.id is stable across loads of the same world and does not depend on
 * the player already having a scoreboard identity. New player-owned data uses
 * this key so /sethome cannot fail just because scoreboardIdentity is missing.
 */
export function getIdentityId(player) {
    try {
        const id = player?.id;

        return typeof id === "string" && id.length > 0 ? id : null;
    } catch {
        return null;
    }
}

/*
 * Old versions stored homes under scoreboardIdentity.id. This helper exists
 * only so we can find and migrate those old records safely.
 *
 * On worlds where scoreboardIdentity is initially undefined, adding the player
 * to a hidden scoreboard objective can make Bedrock expose the identity.
 */
export function getLegacyScoreboardIdentityId(player) {
    try {
        const identity = player?.scoreboardIdentity;
        if (identity) return String(identity.id);
    } catch {}

    try {
        let objective = world.scoreboard.getObjective(LEGACY_IDENTITY_OBJECTIVE);
        if (!objective) {
            objective = world.scoreboard.addObjective(LEGACY_IDENTITY_OBJECTIVE, "Lily WP Identity");
        }

        const currentScore = objective.getScore(player);
        objective.setScore(player, currentScore ?? 0);
    } catch {}

    try {
        const identity = player?.scoreboardIdentity;

        return identity ? String(identity.id) : null;
    } catch {
        return null;
    }
}

export function dimensionId(dimension) {
    const id = dimension?.id ?? "minecraft:overworld";
    if (id.endsWith("overworld")) return "minecraft:overworld";
    if (id.endsWith("nether")) return "minecraft:nether";
    if (id.endsWith("the_end")) return "minecraft:the_end";

    return id;
}

export function locationRecord(player) {
    const location = player.location;

    return {
        x: Math.floor(location.x),
        y: Math.floor(location.y),
        z: Math.floor(location.z),
        dimension: dimensionId(player.dimension),
    };
}

export function teleportToRecord(player, record) {
    const dimension = world.getDimension(record.dimension);
    player.teleport(
        {
            x: Number(record.x) + 0.5,
            y: Number(record.y),
            z: Number(record.z) + 0.5,
        },
        {
            dimension,
            keepVelocity: false,
            checkForBlocks: true,
        },
    );
}

function chunkKey(baseKey, index) {
    return index === 1 ? baseKey : `${baseKey}:${index}`;
}

export function loadObject(baseKey, fallback = {}) {
    try {
        const count = Number(world.getDynamicProperty(`${baseKey}:count`));

        if (!Number.isFinite(count) || count < 1) {
            const raw = world.getDynamicProperty(baseKey);

            return typeof raw === "string" && raw ? JSON.parse(raw) : fallback;
        }

        const merged = {};

        for (let i = 1; i <= count; i++) {
            const raw = world.getDynamicProperty(chunkKey(baseKey, i));
            if (typeof raw !== "string" || !raw) continue;

            const value = JSON.parse(raw);
            if (value && typeof value === "object" && !Array.isArray(value)) {
                Object.assign(merged, value);
            }
        }

        return merged;
    } catch {
        return fallback;
    }
}

export function saveObject(baseKey, value) {
    saveChunkedObject(world, `${baseKey}:count`, (index) => chunkKey(baseKey, index), Object.entries(value ?? {}));
}

export function findOnlinePlayerByName(input, excludingPlayer) {
    const query = cleanName(input);

    if (!query || query.startsWith("@")) {
        return { error: "Enter a player name, not a selector." };
    }

    const lowerQuery = query.toLocaleLowerCase();
    const excludingId = excludingPlayer?.id;
    let partial = null;
    let ambiguous = false;

    for (const player of world.getPlayers()) {
        if (player.id === excludingId) continue;

        const lowerName = player.name.toLocaleLowerCase();

        // Exact matches always win, even after several partial matches.
        if (lowerName === lowerQuery) return { player };
        if (!lowerName.includes(lowerQuery)) continue;
        if (partial) ambiguous = true;
        else partial = player;
    }

    if (ambiguous) {
        return { error: `More than one online player matches "${query}". Use the full name.` };
    }
    if (partial) return { player: partial };

    return { error: `No online player named "${query}" was found.` };
}
