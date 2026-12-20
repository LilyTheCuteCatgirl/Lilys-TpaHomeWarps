import { Player, system, world } from "@minecraft/server";
import { ActionFormData, MessageFormData, ModalFormData } from "@minecraft/server-ui";
import { rememberPlayerName } from "./nameDatabase.js";
import { getHomesForPlayer, registerHomeCommands } from "./commands/home.js";
import { registerManageHomesCommands } from "./commands/managehomes.js";
import { registerRtpCommands } from "./commands/rtp.js";
import { registerSpawnCommands } from "./commands/spawn.js";
import { registerTpaCommands } from "./commands/tpa.js";
import { getAllWarps, registerWarpCommands } from "./commands/warp.js";
import { findOnlinePlayerByName, teleportToRecord } from "./commands/shared.js";

const MENU_ITEMS = new Set(["minecraft:map", "minecraft:filled_map"]);

const LOADED_MESSAGE =
    "§r<§d§lLilys Tpa Warps & homes§4§l v2.0.1§r> §bscripts loaded! \n" + "§7use a map to open the menu or use the custom commands!";

system.beforeEvents.startup.subscribe((event) => {
    const registry = event.customCommandRegistry;

    registerTpaCommands(registry);
    registerRtpCommands(registry);
    registerHomeCommands(registry);
    registerWarpCommands(registry);
    registerSpawnCommands(registry);
    registerManageHomesCommands(registry);
});

world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
    if (!(player instanceof Player)) return;

    // Run on the next tick so identity/name migration and dynamic-property writes
    // happen outside event execution restrictions.
    system.run(() => {
        rememberPlayerName(player);

        if (initialSpawn) {
            player.sendMessage(LOADED_MESSAGE);
        }
    });
});

world.afterEvents.itemUse.subscribe(({ source, itemStack }) => {
    if (!(source instanceof Player) || !itemStack || !MENU_ITEMS.has(itemStack.typeId)) {
        return;
    }

    system.run(() => {
        openMainMenu(source).catch((error) => {
            console.error(`[Lilys Tpa Warps & Homes] Menu error: ${error}`);
        });
    });
});

async function openMainMenu(player) {
    const response = await new ActionFormData()
        .title("§l§dLilys Tpa Warps & Homes")
        .body("§7Choose what you want to do.")
        .button("§lHomes\n§r§7Your private saved locations")
        .button("§lWarps\n§r§7Public server locations")
        .button("§lTeleport Request\n§r§7Send a request to another player")
        .button("§lSpawn\n§r§7Teleport to the server spawn")
        .button("§lCommand Help\n§r§7View all available commands")
        .show(player);

    if (response.canceled) return;

    switch (response.selection) {
        case 0:
            return openHomesMenu(player);

        case 1:
            return openWarpsMenu(player);

        case 2:
            return openTpaMenu(player);

        case 3:
            try {
                player.runCommand("lilywp:spawn");
            } catch {
                player.sendMessage("§cCould not teleport to spawn.");
            }

            return;

        case 4:
            return showHelp(player);
    }
}

async function openHomesMenu(player) {
    const homes = getHomesForPlayer(player);

    const form = new ActionFormData()
        .title("§l§dHomes")
        .body(
            homes.length > 0 ? "§7Choose a home to teleport." : "§7You do not have any homes yet. Use §l/sethome <name>§r§7 to create one.",
        );

    // Names only - never show private coordinates in player menus.
    for (const home of homes) {
        form.button(`§l${home.name}`);
    }

    form.button("§7Back");

    const response = await form.show(player);
    if (response.canceled) return;

    if (response.selection === homes.length) {
        return openMainMenu(player);
    }

    const home = homes[response.selection];
    if (!home) return;

    try {
        teleportToRecord(player, home);
        player.sendMessage(`§aTeleported to home §e${home.name}§a.`);
    } catch {
        player.sendMessage("§cCould not teleport to that home.");
    }
}

async function openWarpsMenu(player) {
    const warps = getAllWarps();

    const form = new ActionFormData()
        .title("§l§dWarps")
        .body(warps.length > 0 ? "§7Choose a public warp to teleport." : "§7There are no public warps yet.");

    // Names only - keep menus clean and video/stream safe.
    for (const warp of warps) {
        form.button(`§l${warp.name}`);
    }

    form.button("§7Back");

    const response = await form.show(player);
    if (response.canceled) return;

    if (response.selection === warps.length) {
        return openMainMenu(player);
    }

    const warp = warps[response.selection];
    if (!warp) return;

    try {
        teleportToRecord(player, warp);
        player.sendMessage(`§aTeleported to warp §e${warp.name}§a.`);
    } catch {
        player.sendMessage("§cCould not teleport to that warp.");
    }
}

async function openTpaMenu(player) {
    const response = await new ModalFormData()
        .title("§l§dTeleport Request")
        .textField("Player name", "Exact or unique partial name")
        .dropdown("Request type", ["Teleport me to them", "Teleport them to me"], 0)
        .submitButton("§lSend Request")
        .show(player);

    if (response.canceled) return;

    const playerName = String(response.formValues?.[0] ?? "").trim();
    const direction = Number(response.formValues?.[1] ?? 0);
    const result = findOnlinePlayerByName(playerName, player);

    if (!result.player) {
        player.sendMessage(`§c${result.error}`);

        return;
    }

    const command = direction === 0 ? "tpa" : "tpahere";
    const safeName = result.player.name.replace(/"/g, "");

    try {
        // The namespace stays internal - the player never needs to see it here.
        player.runCommand(`lilywp:${command} "${safeName}"`);
    } catch {
        player.sendMessage("§cCould not send the teleport request.");
    }
}

async function showHelp(player) {
    await new MessageFormData()
        .title("§l§dCommand Help")
        .body(
            "§d§lPlayer commands§r\n" +
                "§a/tpa <player>\n" +
                "/tpahere <player>\n" +
                "/tpaccept\n" +
                "/tpdeny\n" +
                "/warp [warp name]\n" +
                "/listwarp\n" +
                "/sethome <home name>\n" +
                "/home [home name]\n" +
                "/listhome\n" +
                "/delhome <home name>\n" +
                "/removehome <home name>\n" +
                "/spawn\n" +
                "/rtp\n\n" +
                "§c§lOperator commands§r\n" +
                "§c/addwarp <warp name>\n" +
                "/removewarp <warp name>\n" +
                "/placespawn\n" +
                "/managehomes <player name>\n" +
                "/configrtp\n\n" +
                "§7Tip - names with spaces can be put in quotation marks.",
        )
        .button1("§lBack")
        .button2("§7Close")
        .show(player);
}
