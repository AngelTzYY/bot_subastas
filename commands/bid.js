const { SlashCommandBuilder } = require('discord.js');
const { placeBid } = require('../utils/auctionManager');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('bid')
        .setDescription('Ofertar en la subasta activa')
        .addIntegerOption(opt =>
            opt.setName('cantidad')
                .setDescription('Monto de la oferta')
                .setRequired(true)
        ),

    async execute(interaction) {
        await interaction.deferReply({ ephemeral: true });

        const cantidad = interaction.options.getInteger('cantidad');

        // Validaciones
        if (cantidad <= 0) {
            return interaction.editReply({ content: '❌ No puedes pujar con un valor negativo o cero.' });
        }

        if (cantidad > 500000) {
            return interaction.editReply({ content: '❌ El monto máximo de puja es 500,000.' });
        }

        const res = await placeBid({
            guild: interaction.guild,
            user: interaction.user,
            amount: cantidad
        });

        return interaction.editReply({ content: res });
    }
};
