/**
 * Instancias por canal: una cola/estado/votos/historial/controlador
 * por cada canal de TWITCH_CHANNELS. El catálogo de canciones es compartido.
 */
import { KaraokeQueue } from "./queue.js";
import { PlayerState } from "./playerState.js";
import { History } from "./history.js";
import { ChannelCatalog } from "./catalog.js";
import { createChannelController } from "../sockets/karaokeHandler.js";

/**
 * @param {import("socket.io").Server} io
 * @param {{
 *   channels: string[],
 *   config: { queueMax: number, cooldownUser: number, cooldownGlobal: number },
 *   settings: { getSettings: () => any },
 *   catalog: typeof import("./catalog.js"),
 *   limits: { queueLimitUser: number, queueLimitSub: number },
 *   onSongStartByChannel?: Map<string, (entry: any, meta: any) => void>
 * }} opts
 * @returns {Map<string, ReturnType<typeof createChannelController>>}
 */
export function createInstances(io, opts) {
  /** @type {Map<string, ReturnType<typeof createChannelController>>} */
  const map = new Map();
  for (const channel of opts.channels) {
    const queue = new KaraokeQueue({
      max: opts.config.queueMax,
      cooldownUserSec: opts.config.cooldownUser,
      cooldownGlobalSec: opts.config.cooldownGlobal,
    });
    queue.setLimits(opts.limits.queueLimitUser, opts.limits.queueLimitSub);
    const state = new PlayerState(channel);
    queue.restore(state.data.queue);
    const history = new History(channel);
    const catalog = new ChannelCatalog(channel); // catálogo PROPIO de cada canal
    let controller;
    controller = createChannelController(io, {
      channel,
      queue,
      state,
      catalog,
      settings: opts.settings,
      history,
      onSongStart: opts.onSongStartByChannel?.get(channel),
      // el audio terminó: cerramos la actual y arrancamos la siguiente
      onEnded: async () => {
        await state.stop();
        const started = await controller.playNext();
        if (!started) controller.broadcastState();
      },
    });
    map.set(channel, controller);
  }
  return map;
}

/**
 * Resuelve la instancia para una petición: usa ?ch= o, si solo hay una
 * instancia, esa (compatibilidad con instalación de un solo streamer).
 * @param {Map<string, any>} instances
 * @param {string} [ch]
 */
export function resolveInstance(instances, ch) {
  if (ch) {
    return instances.get(String(ch).toLowerCase().replace(/^#/, "")) ?? null;
  }
  if (instances.size === 1) {
    return [...instances.values()][0];
  }
  return null;
}
