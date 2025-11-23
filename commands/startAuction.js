const { SlashCommandBuilder } = require('discord.js');
const { createAuction } = require('../utils/auctionManager');
const config = require('../config.json');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('subasta')
    .setDescription('Crear una subasta con imagen, duración y mínimo')
    .addAttachmentOption(option =>
      option.setName('imagen')
        .setDescription('Imagen del objeto (obligatorio)')
        .setRequired(true))
    .addStringOption(option =>
      option.setName('duracion')
        .setDescription('Duración: ej. 30s, 1m, 1h, 1d (obligatorio)')
        .setRequired(true))
    .addIntegerOption(option =>
      option.setName('minimo')
        .setDescription('Monto mínimo de puja (obligatorio)')
        .setRequired(true)),

  async execute(interaction) {
    try {
      // -------------------------------------------
      // 🛑 LIMITAR EL COMANDO A 1 CANAL ESPECÍFICO
      // -------------------------------------------
      if (interaction.channel.id !== config.auctionChannel) {
        return interaction.reply({
          content: `❌ Este comando solo puede usarse en <#${config.auctionChannel}>`,
          ephemeral: true
        });
      }

      // Dar tiempo mientras el bot procesa
      await interaction.deferReply({ ephemeral: false });

      const attachment = interaction.options.getAttachment('imagen');
      const durationStr = interaction.options.getString('duracion');
      const minimo = interaction.options.getInteger('minimo');

      // Crear la subasta
      const result = await createAuction({
        interaction,
        image: attachment,
        durationStr,
        minStart: minimo
      });

      return interaction.editReply({ content: result });

    } catch (err) {
      console.error('Error en /subasta:', err);
      return interaction.editReply({
        content: `❌ Error al crear la subasta: ${err.message}`
      });
    }
  }
};
