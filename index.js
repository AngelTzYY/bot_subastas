const fs = require('fs');
const path = require('path');
const {
  Client,
  Collection,
  GatewayIntentBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
} = require('discord.js');

// ==========================================================
// 🔐 TOKEN desde Variables de Entorno (Railway)
// ==========================================================
require('dotenv/config');
const TOKEN = process.env.DISCORD_TOKEN;

if (!TOKEN) {
  console.error("❌ ERROR: No se encontró DISCORD_TOKEN en las variables de entorno.");
  process.exit(1);
}

// ==========================================================
// 🤖 CREAR CLIENTE
// ==========================================================
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.MessageContent
  ]
});

// ==========================================================
// 📦 CARGA DE COMANDOS
// ==========================================================
client.commands = new Collection();
const commandsPath = path.join(__dirname, 'commands');

if (fs.existsSync(commandsPath)) {
  const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));

  for (const file of commandFiles) {
    const filePath = path.join(commandsPath, file);
    const command = require(filePath);

    if (command.data && command.execute) {
      client.commands.set(command.data.name, command);
    } else {
      console.warn(`⚠️ El comando ${file} no contiene 'data' o 'execute'.`);
    }
  }
} else {
  console.warn("⚠️ No existe carpeta 'commands'. Railway no podrá cargar comandos.");
}

// ==========================================================
// 🤖 READY EVENTO
// ==========================================================
client.on('ready', () => {
  console.log(`🤖 Bot conectado como ${client.user.tag}`);
});

// ==========================================================
// 🎛️ MANEJO DE INTERACCIONES (Botones + Slash)
// ==========================================================
client.on("interactionCreate", async (interaction) => {

  // --------------------------------------------
  // 🔘 BOTONES
  // --------------------------------------------
  if (interaction.isButton()) {

    if (interaction.customId === "close_ticket") {
      return interaction.reply({
        content: "¿Seguro que quieres cerrar este ticket?",
        flags: 64,
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId("confirm_close_ticket")
              .setLabel("Sí, cerrar")
              .setEmoji("✔️")
              .setStyle(ButtonStyle.Success),

            new ButtonBuilder()
              .setCustomId("cancel_close_ticket")
              .setLabel("Cancelar")
              .setEmoji("❌")
              .setStyle(ButtonStyle.Secondary)
          )
        ]
      });
    }

    if (interaction.customId === "confirm_close_ticket") {
      await interaction.update({
        content: "🟢 Ticket cerrado correctamente.",
        components: []
      });

      setTimeout(() => {
        interaction.channel?.delete().catch(() => {});
      }, 2000);
    }

    if (interaction.customId === "cancel_close_ticket") {
      return interaction.update({
        content: "❗ Cierre cancelado.",
        components: []
      });
    }

    return;
  }

  // --------------------------------------------
  // 🎯 COMANDOS SLASH
  // --------------------------------------------
  if (interaction.isChatInputCommand()) {
    const command = client.commands.get(interaction.commandName);
    if (!command) return;

    try {
      await command.execute(interaction, client);
    } catch (err) {
      console.error(err);

      if (!interaction.replied) {
        await interaction.reply({
          content: '⚠️ Hubo un error ejecutando el comando.',
          flags: 64
        });
      }
    }
  }
});

// ==========================================================
// 🔑 LOGIN DEL BOT
// ==========================================================
client.login(TOKEN);
