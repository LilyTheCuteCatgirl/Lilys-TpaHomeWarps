// BP/scripts/commands/rtp.js

import { CommandPermissionLevel, world } from "@minecraft/server";
import { ModalFormData } from "@minecraft/server-ui";
import { failure, getCommandPlayer, getIdentityId, loadObject, runNextTick, saveObject, success } from "./shared.js";

// ============================================================
// Dynamic properties
// ============================================================

const RTP_CONFIG_PROPERTY = "lilywaypoints:rtpConfig";

const SPAWN_PROPERTY = "lilywaypoints:spawn";

// ============================================================
// Defaults
// ============================================================

const DEFAULT_RTP_CONFIG = {
    enabled: true,

    // Maximum radius around spawn.
    maxDistance: 20000,

    // Prevent players from RTPing right beside spawn.
    minDistance: 1000,

    // Whether ocean / river destinations are allowed.
    allowWater: false,

    // If false, players must already be in the Overworld.
    allowFromOtherDimensions: false,

    // Seconds between successful RTP uses.
    cooldownSeconds: 60,
};

// ============================================================
// Internal settings
// ============================================================

// How many random locations we will try before giving up.
const MAX_LOCATION_ATTEMPTS = 24;

// Avoid Minecraft's extreme world edge.
const MAX_WORLD_COORDINATE = 29000000;

// Players currently searching for an RTP location.
const activeRtpPlayers = new Set();

// Cooldowns are intentionally session-based.
//
// Server restart = cooldowns reset.
//
// No need to permanently store thousands of timestamps.
const lastRtpTimes = new Map();

// ============================================================
// Dangerous blocks
// ============================================================

const DANGEROUS_SURFACE_BLOCKS = new Set([
    "minecraft:lava",
    "minecraft:flowing_lava",

    "minecraft:fire",
    "minecraft:soul_fire",

    "minecraft:cactus",

    "minecraft:magma",
    "minecraft:magma_block",

    "minecraft:campfire",
    "minecraft:soul_campfire",

    "minecraft:powder_snow",

    "minecraft:sweet_berry_bush",

    "minecraft:wither_rose",

    "minecraft:pointed_dripstone",
]);

const WATER_BLOCKS = new Set(["minecraft:water", "minecraft:flowing_water"]);

// ============================================================
// Permissions
// ============================================================

// ============================================================
// Config
// ============================================================

function getRtpConfig() {
    const saved = loadObject(RTP_CONFIG_PROPERTY, {});

    return {
        ...DEFAULT_RTP_CONFIG,
        ...(saved ?? {}),
    };
}

function saveRtpConfig(config) {
    saveObject(RTP_CONFIG_PROPERTY, config);
}

// ============================================================
// Number validation
// ============================================================

function parseWholeNumber(raw, minimum, maximum) {
    const text = String(raw ?? "").trim();

    if (!text) {
        return null;
    }

    const value = Number(text);

    if (!Number.isFinite(value) || !Number.isInteger(value)) {
        return null;
    }

    if (value < minimum || value > maximum) {
        return null;
    }

    return value;
}

// ============================================================
// RTP center
// ============================================================

function getRtpCenter() {
    /*
     * First try the spawn created with:
     *
     * /placespawn
     *
     * This means your custom Survival Waypoints spawn
     * automatically becomes the center of RTP.
     */

    const savedSpawn = loadObject(SPAWN_PROPERTY, {});

    const savedX = Number(savedSpawn?.x);

    const savedZ = Number(savedSpawn?.z);

    if (Number.isFinite(savedX) && Number.isFinite(savedZ)) {
        return {
            x: savedX,
            z: savedZ,
        };
    }

    /*
     * No custom Lily spawn exists.
     *
     * Fall back to Minecraft's actual world spawn.
     */

    const vanillaSpawn = world.getDefaultSpawnLocation();

    return {
        x: vanillaSpawn.x,
        z: vanillaSpawn.z,
    };
}

// ============================================================
// Random coordinate generation
// ============================================================

function getRandomRtpPosition(center, config) {
    /*
     * Pick uniformly inside a circular ring.
     *
     * Example:
     *
     * minDistance = 1000
     * maxDistance = 20000
     *
     * Players will be somewhere between
     * 1000 and 20000 blocks from spawn.
     */

    const min = Math.max(0, Number(config.minDistance));

    const max = Math.max(min, Number(config.maxDistance));

    const angle = Math.random() * Math.PI * 2;

    /*
     * sqrt gives a more even distribution across
     * the entire area instead of heavily grouping
     * positions toward the center.
     */

    const minSquared = min * min;

    const maxSquared = max * max;

    const distance = Math.sqrt(minSquared + Math.random() * (maxSquared - minSquared));

    const x = Math.floor(center.x + Math.cos(angle) * distance);

    const z = Math.floor(center.z + Math.sin(angle) * distance);

    return {
        x,
        z,
    };
}

// ============================================================
// World border sanity check
// ============================================================

function isInsideSafeWorldRange(x, z) {
    return Math.abs(x) <= MAX_WORLD_COORDINATE && Math.abs(z) <= MAX_WORLD_COORDINATE;
}

// ============================================================
// Landing safety
// ============================================================

function getSafeLandingFromColumn(dimension, x, z, allowWater) {
    let topBlock;

    try {
        topBlock = dimension.getTopmostBlock({
            x,
            z,
        });
    } catch {
        return null;
    }

    if (!topBlock) {
        return null;
    }

    let typeId;

    try {
        typeId = topBlock.typeId;
    } catch {
        return null;
    }

    // ==========================================================
    // Always reject dangerous surfaces.
    // ==========================================================

    if (DANGEROUS_SURFACE_BLOCKS.has(typeId)) {
        return null;
    }

    // ==========================================================
    // Liquids
    // ==========================================================

    let isLiquid = false;

    try {
        isLiquid = topBlock.isLiquid;
    } catch {
        return null;
    }

    if (isLiquid) {
        /*
         * Lava and unknown liquids are NEVER allowed.
         */

        if (!WATER_BLOCKS.has(typeId)) {
            return null;
        }

        /*
         * Water exists here, but the server has
         * water RTP disabled.
         */

        if (!allowWater) {
            return null;
        }
    }

    // ==========================================================
    // Make sure the player has room.
    // ==========================================================

    let feetBlock;
    let headBlock;

    try {
        feetBlock = topBlock.above(1);

        headBlock = topBlock.above(2);
    } catch {
        return null;
    }

    if (!feetBlock || !headBlock) {
        return null;
    }

    try {
        if (!feetBlock.isAir || !headBlock.isAir) {
            return null;
        }
    } catch {
        return null;
    }

    // ==========================================================
    // Destination
    // ==========================================================

    return {
        x: topBlock.x + 0.5,

        y: topBlock.y + 1.01,

        z: topBlock.z + 0.5,
    };
}

// ============================================================
// Temporary chunk loading
// ============================================================

async function inspectRtpLocation(player, dimension, x, z, allowWater, identifier) {
    const manager = world.tickingAreaManager;

    /*
     * One position is enough.
     *
     * The ticking area loads the chunk containing
     * this X/Z coordinate.
     */

    const options = {
        dimension,

        from: {
            x,
            y: 0,
            z,
        },

        to: {
            x,
            y: 0,
            z,
        },
    };

    try {
        if (!manager.hasCapacity(options)) {
            return null;
        }

        await manager.createTickingArea(identifier, options);

        /*
         * createTickingArea resolves once the
         * destination chunks are actually loaded.
         */

        // The player can leave while chunk loading is pending. The finally
        // block still releases the area, without probing an unused column.
        if (!player.isValid) return null;

        return getSafeLandingFromColumn(dimension, x, z, allowWater);
    } catch (error) {
        console.warn("[Lily Waypoints] " + `RTP chunk load failed: ${error}`);

        return null;
    } finally {
        /*
         * We no longer need the ticking area once
         * the destination was inspected.
         */

        try {
            if (manager.hasTickingArea(identifier)) {
                manager.removeTickingArea(identifier);
            }
        } catch {}
    }
}

// ============================================================
// Cooldown
// ============================================================

function getRtpPlayerKey(player) {
    return getIdentityId(player) ?? player.id;
}

function getCooldownRemaining(player, config) {
    const cooldownSeconds = Math.max(0, Number(config.cooldownSeconds) || 0);

    if (cooldownSeconds <= 0) {
        return 0;
    }

    const key = getRtpPlayerKey(player);

    const lastUse = lastRtpTimes.get(key);

    if (!lastUse) {
        return 0;
    }

    const elapsedSeconds = (Date.now() - lastUse) / 1000;

    const remaining = cooldownSeconds - elapsedSeconds;

    return Math.max(0, Math.ceil(remaining));
}

// ============================================================
// RTP
// ============================================================

async function performRtp(player) {
    if (!player.isValid) return;

    const config = getRtpConfig();

    // ==========================================================
    // Enabled
    // ==========================================================

    if (!config.enabled) {
        player.sendMessage("§cRandom teleport is disabled on this server.");

        return;
    }

    // ==========================================================
    // Dimension restriction
    // ==========================================================

    if (!config.allowFromOtherDimensions && player.dimension.id !== "minecraft:overworld") {
        player.sendMessage("§cYou can only use RTP while in the Overworld.");

        return;
    }

    // ==========================================================
    // Cooldown
    // ==========================================================

    const cooldownRemaining = getCooldownRemaining(player, config);

    if (cooldownRemaining > 0) {
        player.sendMessage(`§cYou must wait §e${cooldownRemaining} seconds §cbefore using RTP again.`);

        return;
    }

    // ==========================================================
    // Already searching
    // ==========================================================

    const playerKey = getRtpPlayerKey(player);

    if (activeRtpPlayers.has(playerKey)) {
        player.sendMessage("§cAn RTP search is already running for you.");

        return;
    }

    activeRtpPlayers.add(playerKey);

    try {
        const overworld = world.getDimension("overworld");

        const center = getRtpCenter();

        player.sendMessage("§7Searching for a safe random location...");

        // ========================================================
        // Search
        // ========================================================

        for (let attempt = 1; attempt <= MAX_LOCATION_ATTEMPTS; attempt++) {
            if (!player.isValid) return;

            const candidate = getRandomRtpPosition(center, config);

            if (!isInsideSafeWorldRange(candidate.x, candidate.z)) {
                continue;
            }

            const tickingAreaId = (
                "lilywp_rtp_" +
                String(playerKey).replace(/[^a-zA-Z0-9_-]/g, "_") +
                "_" +
                Date.now() +
                "_" +
                attempt
            ).slice(0, 80);

            const destination = await inspectRtpLocation(
                player,
                overworld,
                candidate.x,
                candidate.z,
                Boolean(config.allowWater),
                tickingAreaId,
            );

            if (!player.isValid) return;

            if (!destination) {
                continue;
            }

            // ======================================================
            // Teleport
            // ======================================================

            try {
                player.teleport(destination, {
                    dimension: overworld,

                    checkForBlocks: true,

                    keepVelocity: false,
                });
            } catch {
                /*
                 * Something changed between validation
                 * and teleport.
                 *
                 * Try another destination.
                 */
                continue;
            }

            // ======================================================
            // Successful RTP
            // ======================================================

            lastRtpTimes.set(playerKey, Date.now());

            /*
             * Intentionally NO coordinates here.
             *
             * Stream / video safe.
             */

            player.sendMessage("§aRandom teleport successful!");

            try {
                player.playSound("mob.endermen.portal");
            } catch {}

            return;
        }

        // ========================================================
        // Failed
        // ========================================================

        player.sendMessage("§cCould not find a safe RTP location. Try again.");
    } finally {
        activeRtpPlayers.delete(playerKey);
    }
}

// ============================================================
// Config UI
// ============================================================

async function openRtpConfig(admin) {
    const config = getRtpConfig();

    const form = new ModalFormData()
        .title("§lRTP Configuration")

        // -------------------------------------------------------
        // Distances
        // -------------------------------------------------------

        .textField("Maximum distance from spawn", "Example: 20000", {
            defaultValue: String(config.maxDistance),
        })

        .textField("Minimum distance from spawn", "Example: 1000", {
            defaultValue: String(config.minDistance),
        })

        // -------------------------------------------------------
        // Toggles
        // -------------------------------------------------------

        .toggle("RTP enabled", {
            defaultValue: Boolean(config.enabled),
        })

        .toggle("Allow RTP in water", {
            defaultValue: Boolean(config.allowWater),
        })

        .toggle("Allow use from Nether / End", {
            defaultValue: Boolean(config.allowFromOtherDimensions),
        })

        // -------------------------------------------------------
        // Cooldown
        // -------------------------------------------------------

        .textField("RTP cooldown in seconds", "Example: 60", {
            defaultValue: String(config.cooldownSeconds),
        })

        /*
         * No §f.
         *
         * Normal bold button like requested.
         */
        .submitButton("§lSave RTP Settings");

    const response = await form.show(admin);

    if (response.canceled) {
        return;
    }

    const values = response.formValues ?? [];

    /*
     * IMPORTANT:
     *
     * formValues are returned in the exact same
     * order the controls were added.
     */

    const maxDistanceRaw = values[0];

    const minDistanceRaw = values[1];

    const enabled = Boolean(values[2]);

    const allowWater = Boolean(values[3]);

    const allowFromOtherDimensions = Boolean(values[4]);

    const cooldownRaw = values[5];

    // ==========================================================
    // Validate maximum distance
    // ==========================================================

    const maxDistance = parseWholeNumber(maxDistanceRaw, 1, MAX_WORLD_COORDINATE);

    if (maxDistance === null) {
        admin.sendMessage("§cMaximum RTP distance must be a whole number between 1 and 29000000.");

        return;
    }

    // ==========================================================
    // Validate minimum distance
    // ==========================================================

    const minDistance = parseWholeNumber(minDistanceRaw, 0, MAX_WORLD_COORDINATE);

    if (minDistance === null) {
        admin.sendMessage("§cMinimum RTP distance must be a whole number between 0 and 29000000.");

        return;
    }

    if (minDistance > maxDistance) {
        admin.sendMessage("§cMinimum RTP distance cannot be larger than the maximum distance.");

        return;
    }

    // ==========================================================
    // Validate cooldown
    // ==========================================================

    const cooldownSeconds = parseWholeNumber(cooldownRaw, 0, 86400);

    if (cooldownSeconds === null) {
        admin.sendMessage("§cCooldown must be a whole number between 0 and 86400 seconds.");

        return;
    }

    // ==========================================================
    // Save
    // ==========================================================

    const newConfig = {
        enabled,

        maxDistance,

        minDistance,

        allowWater,

        allowFromOtherDimensions,

        cooldownSeconds,
    };

    saveRtpConfig(newConfig);

    admin.sendMessage("§aRTP configuration saved.");
}

// ============================================================
// Command registration
// ============================================================

export function registerRtpCommands(customCommandRegistry) {
    // ----------------------------------------------------------
    // /lilywp:rtp
    // ----------------------------------------------------------

    customCommandRegistry.registerCommand(
        {
            name: "lilywp:rtp",

            description: "Teleport to a random safe location.",

            permissionLevel: CommandPermissionLevel.Any,

            cheatsRequired: false,
        },

        (origin) => {
            const player = getCommandPlayer(origin);

            if (!player) {
                return failure("This command can only be used by a player.");
            }

            runNextTick(() => {
                performRtp(player).catch((error) => {
                    console.error("[Lily Waypoints] " + `RTP error: ${error}`);

                    try {
                        activeRtpPlayers.delete(getRtpPlayerKey(player));
                    } catch {}

                    player.sendMessage("§cAn error occurred while trying to RTP.");
                });
            });

            return success("Starting random teleport...");
        },
    );

    // ----------------------------------------------------------
    // /lilywp:configrtp
    // ----------------------------------------------------------

    customCommandRegistry.registerCommand(
        {
            name: "lilywp:configrtp",

            description: "Configure random teleport settings.",

            permissionLevel: CommandPermissionLevel.GameDirectors,

            cheatsRequired: false,
        },

        (origin) => {
            const player = getCommandPlayer(origin);

            if (!player) {
                return failure("This command can only be used by a player.");
            }

            runNextTick(() => {
                openRtpConfig(player).catch((error) => {
                    console.error("[Lily Waypoints] " + `RTP config UI error: ${error}`);

                    player.sendMessage("§cCould not open the RTP configuration.");
                });
            });

            return success("Opening RTP configuration...");
        },
    );
}
