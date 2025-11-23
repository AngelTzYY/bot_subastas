const { SlashCommandBuilder } = require("discord.js");
const { endAuction } = require("../utils/auctionManager");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("endauction")
    .setDescription("Terminar la subasta actual"), 

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: false });

    try {
      // Pasamos interaction para que endAuction tenga el canal
      const result = await endAuction(interaction);

      return interaction.editReply({
        content: result || "⚠️ No se recibió respuesta del sistema."
      });

    } catch (err) {
      console.error("Error en /endauction:", err);
      return interaction.editReply({
        content: `❌ Error al terminar la subasta: ${err.message}`
      });
    }
  }
};
