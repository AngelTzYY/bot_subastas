const { EmbedBuilder } = require('discord.js');
const { minReactions } = require("../config.json");

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
} = require("discord.js");

let state = {
  active: null,               // Subasta activa
  queue: [],                  // Cola de subastas pendientes
  cooldowns: new Map(),       // Map userId => timestamp fin cooldown
  lastWinnerMsg: null,        // Último mensaje del ganador
  ticketCounter: 1            // Contador de tickets
};

/**
 * parseDuration('30s'|'1m'|'1h'|'1d') => ms
 */
function parseDurationToMs(str) {
  if (!str || typeof str !== 'string') return null;
  const m = str.trim().match(/^(\d+)\s*([smhd])$/i);
  if (!m) return null;
  const val = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (isNaN(val) || val <= 0) return null;

  switch (unit) {
    case 's': return val * 1000;
    case 'm': return val * 60 * 1000;
    case 'h': return val * 60 * 60 * 1000;
    case 'd': return val * 24 * 60 * 60 * 1000;
    default: return null;
  }
}

async function getOrCreateRole(guild, name) {
  let role = guild.roles.cache.find(r => r.name === name);
  if (!role) {
    try {
      role = await guild.roles.create({ name, reason: 'Roles para subastas' });
    } catch (err) {
      console.warn('No se pudo crear rol', name, err);
    }
  }
  return role;
}

/**
 * createAuction({ interaction, image, durationStr, minStart })
 */
async function createAuction({ interaction, image, durationStr, minStart }) {
  const userId = interaction?.user?.id;
  const now = Date.now();

  // Protección si interaction viene nulo
  if (!interaction || !interaction.user) {
    throw new Error('Error interno: interacción inválida.');
  }

  // Verificar cooldown
  if (state.cooldowns.has(userId)) {
    const cooldownEnd = state.cooldowns.get(userId);
    if (now < cooldownEnd) {
      const remaining = Math.ceil((cooldownEnd - now) / 1000 / 60);
      return `⏳ Debes esperar ${remaining} minutos antes de crear otra subasta.`;
    }
  }

  // Validación de imagen
  if (!image) throw new Error('Debes adjuntar una imagen.');
  if (!image.contentType || !image.contentType.startsWith('image')) {
    if (!image.url || !/\.(png|jpe?g|gif|webp)(\?.*)?$/i.test(image.url)) {
      throw new Error('El archivo debe ser una imagen válida.');
    }
  }

  // Validación fuerte del formato de duración
  if (!/^\d+(s|m|h|d)$/i.test(durationStr)) {
    throw new Error('Duración inválida. Usa ejemplos como 30s, 1m, 1h o 1d.');
  }

  const durationMs = parseDurationToMs(durationStr);
  if (!durationMs) {
    throw new Error('Duración inválida. Usa 30s, 1m, 1h o 1d.');
  }

  // Duración máxima: 5 minutos
  const maxDurationMs = 5 * 60 * 1000;
  if (durationMs > maxDurationMs) {
    throw new Error('La duración máxima de una subasta es de 5 minutos.');
  }

  // Procesar el mínimo inicial
  if (typeof minStart === 'string') {
    minStart = minStart.replace(/\./g, '');
  }

  minStart = Number(minStart);

  if (!Number.isInteger(minStart) || minStart <= 0) {
    throw new Error('El mínimo debe ser un número válido mayor a 0.');
  }

  if (minStart > 500000) {
    throw new Error('El mínimo no puede exceder los 500.000 CLP.');
  }

  // Datos que SIEMPRE deben existir para evitar errores en placeBid
  const auctionData = {
    interaction,
    image,
    durationMs,
    durationStr,
    minStart,
    userId,
    settings: {
      minStart // ← clave para evitar el error en placeBid()
    }
  };

  // Si ya hay una subasta activa → enviarla a la cola
  if (state.active) {
    state.queue.push(auctionData);
    return `⏳ Subasta añadida a la cola. Posición: ${state.queue.length}`;
  }

  // Si no hay subasta activa → iniciar
  return await _startPendingAuction(auctionData);
}



/**
 * Función interna para iniciar la subasta pendiente
 */
async function _startPendingAuction({ interaction, image, durationMs, durationStr, minStart, userId }) {

  const minReactions = 2; // TOTAL incluyendo la reacción del BOT

  const channel = interaction.channel;
  const ownerId = userId;
  const guild = channel.guild;
  const guildObj = await guild.fetch();

  if (state.lastWinnerMsg) {
    await channel.send('─────────────────────────────');
  }

  function formatCLP(num) {
    return num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  }

  const embed = new EmbedBuilder()
    .setTitle('🔶 Subasta pendiente')
    .setDescription(
      `La subasta está **PENDIENTE**.\n` +
      `Debe alcanzar **${minReactions}** reacciones 👍 para comenzar.\n\n` +
      `⏳ Si no llega al mínimo en **5 minutos**, se cancelará.`
    )
    .addFields(
      { name: 'Subastador', value: `<@${ownerId}>`, inline: true },
      { name: 'Mínimo de inicio', value: formatCLP(minStart), inline: true },
      { name: 'Duración real', value: durationStr, inline: true },
      { name: 'Estado', value: 'PENDIENTE', inline: true }
    )
    .setImage(image.url)
    .setTimestamp();

  const msg = await channel.send({ embeds: [embed] });

  // 🔥 EL BOT REACCIONA Y ESTA REACCIÓN SI CUENTA
  await msg.react('👍');

  state.active = {
    guildId: interaction.guildId,
    channelId: channel.id,
    messageId: msg.id,
    ownerId,
    imageUrl: image.url,
    durationMs,
    durationStr,
    minStart,
    highestBid: minStart - 1,
    highestBidder: null,
    participants: new Set(),
    pending: true,
    pendingTimeout: null,
    endTimeout: null
  };

  const validationMs = 5 * 60 * 1000; // 5 minutos

  // CANCELACIÓN SI NO SE LOGRA EL MINIMO
  state.active.pendingTimeout = setTimeout(async () => {
    if (state.active && state.active.pending) {

      try {
        const cancelledEmbed = new EmbedBuilder()
          .setTitle('❌ Subasta cancelada')
          .setDescription(
            `La subasta **NO se ha realizado**.\n` +
            `No se alcanzaron las **${minReactions}** reacciones necesarias.`
          )
          .addFields(
            { name: 'Subastador', value: `<@${ownerId}>`, inline: true },
            { name: 'Estado', value: '❌ No realizada', inline: true }
          )
          .setImage(image.url)
          .setTimestamp();

        const fetched = await channel.messages.fetch(state.active.messageId);
        await fetched.edit({ embeds: [cancelledEmbed] });

      } catch (err) {
        console.error('Error editando embed cancelado:', err);
      }

      const reducedCooldownMs = 5 * 60 * 1000;
      state.cooldowns.set(ownerId, Date.now() + reducedCooldownMs);

      // Remover roles
      const subRole = guildObj.roles.cache.find(r => r.name === 'Subastador');
      if (subRole) {
        const owner = await guildObj.members.fetch(ownerId).catch(() => null);
        if (owner) owner.roles.remove(subRole).catch(() => {});
      }

      const partRole = guildObj.roles.cache.find(r => r.name === 'Participante');
      if (partRole) {
        for (const uid of state.active.participants) {
          const member = await guildObj.members.fetch(uid).catch(() => null);
          if (member) member.roles.remove(partRole).catch(() => {});
        }
      }

      await channel.send(
        `❌ **Subasta no realizada**\n` +
        `No se alcanzaron las reacciones mínimas.\n` +
        `⏳ Debes esperar **5 minutos** para iniciar otra.`
      );

      state.active = null;
      _nextInQueue(channel.guild);
    }
  }, validationMs);

  // ========= COLLECTOR =========
  const filter = (reaction, user) =>
    reaction.emoji.name === '👍' && !user.bot; // el bot no debe disparar eventos

  const collector = msg.createReactionCollector({
    filter,
    dispose: true,
    time: validationMs
  });

  collector.on('collect', async (reaction) => {

    const totalReactions = reaction.count ?? 0; // INCLUYE la del bot

    if (state.active && state.active.pending && totalReactions >= minReactions) {
      try {
        clearTimeout(state.active.pendingTimeout);
        await startAuction(msg); // 🚀 INICIA LA SUBASTA
        collector.stop('started');
      } catch (err) {
        console.error('Error al iniciar subasta:', err);
      }
    }
  });

  return `✅ Subasta creada. Esperando ${minReactions} reacciones para iniciar.`;
}





async function placeBid({ guild, user, amount }) {

  if (!state.active)
    return '❌ No hay subasta activa.';

  if (state.active.pending)
    return '❌ Aún no inicia la subasta.';

  state.active.highestBid ??= 0;
  state.active.minStart ??= state.active.settings?.minStart ?? 1;

  try {
    // VALIDACIONES
    if (user.id === state.active.ownerId)
      return '❌ No puedes pujar en tu propia subasta.';

    if (typeof amount === 'string')
      amount = Number(amount.replace(/\./g, ''));

    if (!Number.isInteger(amount) || amount <= 0)
      return '❌ Monto inválido.';

    if (amount > 500000)
      return '❌ Máximo permitido: 500.000 CLP.';

    if (amount <= state.active.highestBid || amount < state.active.minStart)
      return `❌ Debes superar ${formatCLP(Math.max(state.active.highestBid, state.active.minStart))}.`;

    // APLICAR PUJA
    state.active.highestBid = amount;
    state.active.highestBidder = user.id;
    state.active.participants.add(user.id);

    const channel = await guild.channels.fetch(state.active.channelId).catch(() => null);
    if (!channel) return '⚠️ Canal eliminado.';

    const msg = await channel.messages.fetch(state.active.messageId).catch(() => null);
    if (!msg) return '⚠️ Mensaje de subasta no encontrado.';

    // ================================
    // EMBED SIMPLE Y LIMPIO (1 EDIT)
    // ================================
    const embed = new EmbedBuilder()
      .setTitle('💰 Nueva Puja')
      .setDescription(
        `🔼 **${formatCLP(amount)}**\n👤 Postor: <@${user.id}>`
      )
      .addFields(
        { name: 'Mínimo', value: formatCLP(state.active.minStart), inline: true },
        { name: 'Duración', value: state.active.durationStr, inline: true },
        { name: 'Estado', value: 'ACTIVA', inline: true }
      )
      .setImage(state.active.imageUrl)
      .setColor('#00ff88');

    await msg.edit({ embeds: [embed] }).catch(() => {});

    // ================================
    // MENSAJE DE IMPACTO SIMPLE
    // ================================
    channel.send(`💰 Nueva puja de **${formatCLP(amount)}** por <@${user.id}>`)
      .then(m => setTimeout(() => m.delete().catch(() => {}), 1500));

    // ================================
    // UNA SOLA REACCIÓN (SIN SPAM)
    // ================================
    msg.reactions.removeAll().catch(() => {});
    await msg.react('⚡').catch(() => {});

    // ================================
    // ROL DE PARTICIPANTE
    // ================================
    const member = await guild.members.fetch(user.id).catch(() => null);
    if (member) {
      const partRole = await getOrCreateRole(guild, 'Participante');
      if (partRole) member.roles.add(partRole).catch(() => {});
    }

    return `✅ Puja aceptada: ${formatCLP(amount)}`;

  } catch (err) {
    console.error('Error en placeBid:', err);
    return '⚠️ Error inesperado al procesar la puja.';
  }
}






// 🔓 LIBERAR LOCK SIEMPRE
function unlock(msg) {
  state.bidLock = false;
  return msg;
}

function wait(ms) {
  return new Promise(res => setTimeout(res, ms));
}





/**
 * startAuction(message)
 */
async function startAuction(message) { 
  if (!state.active) throw new Error('No hay subasta activa.');
  if (!state.active.pending) return;

  const channel = message.channel;
  const guild = message.guild;
  const active = state.active;

  active.pending = false;
  active.endAt = Date.now() + active.durationMs;

  function formatCLP(num) {
    return num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  }

  // ---- Cooldown de 15 minutos para el dueño ----
  state.cooldowns.set(active.ownerId, Date.now() + 900000);

  // ---- Asignar rol propietario ----
  const subRole = await getOrCreateRole(guild, 'Subastador');
  try {
    const owner = await guild.members.fetch(active.ownerId);
    if (owner) await owner.roles.add(subRole);
  } catch {}

  // ---- Crear embed inicial ----
  let embed = new EmbedBuilder()
    .setTitle('🟢 Subasta ACTIVA')
    .setDescription(
      `La subasta **ha comenzado**.\n` +
      `Usa \`/bid\` para ofertar.\n\n` +
      `Mayor puja: ${
        active.highestBid > (active.minStart - 1)
          ? `**${active.highestBid}** por <@${active.highestBidder}>`
          : 'Sin ofertas aún'
      }`
    )
    .addFields(
      { name: 'Subastador', value: `<@${active.ownerId}>`, inline: true },
      { name: 'Mínimo $CLP 💵', value: formatCLP(active.minStart), inline: true },
      { name: 'Tiempo restante ⌚', value: formatRemaining(active.endAt), inline: true },
      { name: 'Estado', value: 'ACTIVA', inline: true }
    )
    .setImage(active.imageUrl)
    .setTimestamp();

    await message.edit({ embeds: [embed] });

    // --------------------------------------------------------------
    // 📌 FIJAR EL MENSAJE DE LA SUBASTA
    // --------------------------------------------------------------
    try {
      await message.pin();
      active.pinnedMessageId = message.id;
    
      // --------------------------------------------------------------
      // ⏱️ Aviso con cooldown de 15 minutos
      // --------------------------------------------------------------
      const COOLDOWN_MS = 15 * 60 * 1000; // 15 minutos
      const now = Date.now();
    
      // Si nunca se envió el aviso, inicializamos
      state.lastAvisoTimestamp = state.lastAvisoTimestamp || 0;
    
      if (now - state.lastAvisoTimestamp >= COOLDOWN_MS) {
        await channel.send(
          "📌 **La subasta ha comenzado.**\nSi quieres ver siempre el tiempo restante, toca el mensaje fijado arriba."
        );
    
        // Guardar hora del aviso
        state.lastAvisoTimestamp = now;
      } else {
        console.log(
          `⏳ Aviso no enviado — quedan ${
            ((COOLDOWN_MS - (now - state.lastAvisoTimestamp)) / 60000).toFixed(1)
          } min de cooldown.`
        );
      }
    
    } catch (e) {
      console.warn("No se pudo fijar el mensaje:", e);
    }

  // --------------------------------------------------------------
  // 🕒 CONTADOR EN TIEMPO REAL (cada 1s)
  // --------------------------------------------------------------
  active.updateInterval = setInterval(async () => {
    const now = Date.now();
    const remainingMs = active.endAt - now;
    const remainingSec = Math.floor(remainingMs / 1000);

    // Si terminó el tiempo
    if (remainingSec <= 0) {
      clearInterval(active.updateInterval);
      try {
        await finishAuction(channel);
      } catch (err) {
        console.error('Error al finalizar:', err);
      }
      return;
    }

    // 🔥 Zoom de los últimos segundos
    let displayTime = formatRemaining(active.endAt);

    if (remainingSec <= 10) {
      const zoomLevels = {
        10: '**10**',
        9: '**9**',
        8: '**8**',
        7: '**7**',
        6: '**6**',
        5: '**5**',
        4: '**4**',
        3: '**3**',
        2: '**2**',
        1: '**1**',
        0: '**SE TERMINO 🛑**'
      };
      displayTime = zoomLevels[remainingSec] ?? displayTime;
    }

    function formatCLP(num) {
      return num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    }
    

    // Embed actualizado
    let updatedEmbed = new EmbedBuilder()
      .setTitle(
        remainingSec <= 10 
          ? '🔴 ⏳ ÚLTIMOS SEGUNDOS' 
          : '🟢 Subasta ACTIVA'
      )
      .setDescription(
        `La subasta está en curso.\nUsa \`/bid\` para ofertar.\n\n` +
        `Mayor puja: ${
          active.highestBid > (active.minStart - 1)
            ? `**${formatCLP(active.highestBid)}** por <@${active.highestBidder}>`
            : 'Sin ofertas aún'
        }`
      )
      .addFields(
        { name: 'Subastador', value: `<@${active.ownerId}>`, inline: true },
        { name: 'Mínimo $CLP 💵', value: formatCLP(active.minStart), inline: true },
        { name: 'Tiempo restante ⌚', value: displayTime, inline: true },
        { name: 'Estado', value: 'ACTIVA', inline: true }
      )
      .setImage(active.imageUrl)
      .setTimestamp();

    // Cambiar color en últimos segundos
    if (remainingSec <= 10) {
      updatedEmbed.setColor(0xff0000);
    }

    try {
      await message.edit({ embeds: [updatedEmbed] });
    } catch (err) {
      console.error('Error editando mensaje:', err);
    }

  }, 1000);

  // --------------------------------------------------------------
  // ⏳ TEMPORIZADOR FINAL
  // --------------------------------------------------------------
  active.endTimeout = setTimeout(async () => {
    clearInterval(active.updateInterval);
    try {
      await finishAuction(channel);
    } catch (err) {
      console.error('Error al finalizar:', err);
    }
  }, active.durationMs);
}





// Formato CLP
function formatCLP(num) {
  return num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

//
// =========================================================
// 🟩 FUNCIÓN FINALIZAR SUBASTA (COMPLETA)
// =========================================================
//
async function finishAuction(channel) {
  if (!state.active) return;

  // ==========================================
  // 🔒 CANDADO ANTI-DOBLE-EJECUCIÓN
  // ==========================================
  if (state.active.finishing) return;
  state.active.finishing = true;
  // ==========================================

  const active = state.active;
  const guild = channel.guild;
  const guildObj = await guild.fetch();

  const ownerId = active.ownerId;
  const winnerId = active.highestBidder;
  const msg = await channel.messages.fetch(active.messageId).catch(() => null);

  // ============================
  // 🔴 DESFIJAR MENSAJE PINNED
  // ============================
  try {
    if (active.pinnedMessageId) {
      const pinned = await channel.messages
        .fetch(active.pinnedMessageId)
        .catch(() => null);

      if (pinned) await pinned.unpin().catch(() => {});
    }
  } catch (e) {}

  // ============================
  // 🔴 CASO 1 - SIN GANADOR
  // ============================
  if (!winnerId) {
    state.cooldowns.set(ownerId, Date.now() + 5 * 60 * 1000);

    if (msg) {
      const finalEmbed = new EmbedBuilder()
        .setTitle("❌ Subasta FINALIZADA - Sin ofertas")
        .setDescription("La subasta terminó sin ofertas.")
        .addFields(
          { name: "Estado", value: "Sin postores", inline: true },
          {
            name: "Participantes",
            value: String(active.participants?.size || 0),
            inline: true
          }
        )
        .setImage(active.imageUrl)
        .setTimestamp()
        .setColor(0xff0000);

      await msg.edit({ embeds: [finalEmbed] }).catch(() => {});
    }
  }

  // ============================
  // 🟢 CASO 2 - CON GANADOR
  // ============================
  else {
    const winnerTag = `<@${winnerId}>`;

    state.cooldowns.set(ownerId, Date.now() + 15 * 60 * 1000);

    if (msg) {
      const finalEmbed = new EmbedBuilder()
        .setTitle("🏁 Subasta FINALIZADA")
        .setDescription(
          `Ganador: ${winnerTag}\nPuja ganadora: ${formatCLP(
            active.highestBid
          )} CLP`
        )
        .addFields(
          { name: "Estado", value: "Completada", inline: true },
          {
            name: "Puja más alta",
            value: `${formatCLP(active.highestBid)} por ${winnerTag}`,
            inline: true
          },
          {
            name: "Participantes",
            value: String(active.participants?.size || 0),
            inline: true
          }
        )
        .setImage(active.imageUrl)
        .setTimestamp()
        .setColor(0x00ff00);

      await msg.edit({ embeds: [finalEmbed] }).catch(() => {});
    }

    // ============================
    // 🟦 CREAR TICKET
    // ============================
    try {
      const ticketId = state.ticketCounter++;
      const ticketName = `ticket-${ticketId}`;

      const ticketChannel = await guild.channels.create({
        name: ticketName,
        type: 0,
        permissionOverwrites: [
          { id: guild.roles.everyone, deny: ["ViewChannel"] },
          {
            id: ownerId,
            allow: ["ViewChannel", "SendMessages", "ReadMessageHistory"]
          },
          {
            id: winnerId,
            allow: ["ViewChannel", "SendMessages", "ReadMessageHistory"]
          }
        ]
      });

      const closeButton = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("close_ticket")
          .setLabel("Cerrar Ticket")
          .setEmoji("🔒")
          .setStyle(ButtonStyle.Danger)
      );

      await ticketChannel.send({
        content:
          `🎫 **Ticket #${ticketId} creado**\n` +
          `Subasta finalizada.\n\n` +
          `👑 **Ganador:** <@${winnerId}>\n` +
          `🧑‍💼 **Subastador:** <@${ownerId}>\n` +
          `💰 **Puja ganadora:** ${formatCLP(active.highestBid)} CLP\n\n` +
          `Coordinen el intercambio aquí.`,
        components: [closeButton]
      });
    } catch (err) {
      console.error("Error creando ticket:", err);
    }
  }

  // ============================
  // QUITAR ROLES
  // ============================
  const subRole = guildObj.roles.cache.find((r) => r.name === "Subastador");
  if (subRole) {
    const owner = await guildObj.members.fetch(ownerId).catch(() => null);
    if (owner) owner.roles.remove(subRole).catch(() => {});
  }

  const partRole = guildObj.roles.cache.find((r) => r.name === "Participante");
  if (partRole) {
    for (const uid of active.participants) {
      const member = await guildObj.members.fetch(uid).catch(() => null);
      if (member) member.roles.remove(partRole).catch(() => {});
    }
  }

  // ============================
  // LIMPIEZA GENERAL
  // ============================
  clearInterval(active.updateInterval);
  clearTimeout(active.endTimeout);

  state.active = null;

  setTimeout(() => {
    _nextInQueue(channel.guild);
  }, 3000);
}


module.exports = { finishAuction };








function formatRemaining(endAt) {
  const ms = endAt - Date.now();
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;

  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}



/**
 * endAuction(interaction)
 */
async function endAuction(interaction) {
  if (!state.active) return "⚠️ No hay ninguna subasta activa para terminar.";

  const channel = interaction.channel;
  const active = state.active;
  const guild = channel.guild;
  const guildObj = await guild.fetch();
  const ownerId = active.ownerId;
  const hasWinner = !!active.highestBidder;

  // Limpiar timeouts
  if (active.endTimeout) clearTimeout(active.endTimeout);
  if (active.pendingTimeout) clearTimeout(active.pendingTimeout);

  // ----------------------------------------------
  // FUNCIÓN AUXILIAR PARA BORRAR ROLES
  // ----------------------------------------------
  const removeRoles = async () => {

    const subRole = guildObj.roles.cache.find(r => r.name === 'Subastador');
    if (subRole) {
      const owner = await guildObj.members.fetch(ownerId).catch(() => null);
      if (owner) owner.roles.remove(subRole).catch(() => {});
    }

    const partRole = guildObj.roles.cache.find(r => r.name === 'Participante');
    if (partRole && active.participants) {
      for (const uid of active.participants) {
        const member = await guildObj.members.fetch(uid).catch(() => null);
        if (member) member.roles.remove(partRole).catch(() => {});
      }
    }
  };

  // ----------------------------------------------------
  // ❌ CASO: SUBASTA SIN POSTORES
  // ----------------------------------------------------
  if (!hasWinner) {

    const reducedCooldown = 5 * 60 * 1000;
    state.cooldowns.set(ownerId, Date.now() + reducedCooldown);

    await channel.send(
      `❌ **Subasta no realizada**\n` +
      `No hubo postores.\n` +
      `⏳ Deberás esperar **5 minutos** para crear otra.\n` +
      `📉 Se descontaron **10 minutos del cooldown estándar**.`
    );

    await removeRoles();

    state.active = null;
    _nextInQueue(guild);

    return `❌ Subasta cancelada sin postores. Cooldown de 5 minutos aplicado.`;
  }

  // ----------------------------------------------------
  // 🟢 CASO: SUBASTA CON GANADOR
  // ----------------------------------------------------
  const winner = `<@${active.highestBidder}>`;
  const amount = active.highestBid;

  const resultMsg = await channel.send(
    `🏁 **Subasta finalizada**\n` +
    `Ganador: ${winner}\n` +
    `Monto: **${amount}**`
  );

  state.lastWinnerMsg = resultMsg;

  const fullCooldown = 15 * 60 * 1000;
  state.cooldowns.set(ownerId, Date.now() + fullCooldown);

  await removeRoles();

  state.active = null;
  _nextInQueue(guild);

  return `🏁 Subasta finalizada. Ganador: ${winner}, monto: ${amount}`;
}



/**
 * Función interna para iniciar la siguiente subasta de la cola
 */
async function _nextInQueue(guild) {
  if (!state.queue.length) return;

  const nextAuction = state.queue.shift();
  await _startPendingAuction(nextAuction);
}

module.exports = {
  createAuction,
  startAuction,
  finishAuction,
  parseDurationToMs,
  endAuction,
  startAuction,
  finishAuction,
  placeBid
};
