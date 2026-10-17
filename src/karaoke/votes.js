/**
 * Votos para saltar la canción actual.
 * Se resetean automáticamente al cambiar de canción (por número).
 */
export class VoteBox {
  /** @param {number} threshold */
  constructor(threshold = 5) {
    this.threshold = Math.max(1, threshold);
    /** @type {Set<string>} */
    this.voters = new Set();
    this.songNumber = null;
  }

  setThreshold(n) {
    this.threshold = Math.max(1, Number(n) || 1);
  }

  /**
   * Registra el voto de un usuario para la canción actual.
   * Si cambia de canción, empieza de cero.
   * @param {string} user
   * @param {number} songNumber
   * @returns {{ count: number, threshold: number, done: boolean, changedSong: boolean }}
   */
  enter(user, songNumber) {
    let changedSong = false;
    if (this.songNumber !== songNumber) {
      this.songNumber = songNumber;
      this.voters = new Set();
      changedSong = true;
    }
    if (user) this.voters.add(String(user).toLowerCase());
    return {
      count: this.voters.size,
      threshold: this.threshold,
      done: this.voters.size >= this.threshold,
      changedSong,
    };
  }

  /** Estado actual sin votar (para pintar en panel/overlay). */
  peek(songNumber) {
    if (this.songNumber !== songNumber) return { count: 0, threshold: this.threshold };
    return { count: this.voters.size, threshold: this.threshold };
  }

  reset() {
    this.voters = new Set();
    this.songNumber = null;
  }
}
