import { HttpError } from './http.js';

/** Compteur d'essais en mémoire (une seule instance du serveur), purgé au fil de l'eau. */
export class RateLimit {
  private hits = new Map<string, { count: number; until: number }>();
  constructor(
    private max: number,
    private windowMs: number,
    private message = 'Trop de tentatives, réessayez dans quelques minutes',
  ) {}

  private live(key: string) {
    const e = this.hits.get(key);
    if (e && e.until > Date.now()) return e;
    this.hits.delete(key);
    return undefined;
  }
  check(key: string) {
    if ((this.live(key)?.count ?? 0) >= this.max) throw new HttpError(429, this.message);
  }
  add(key: string) {
    if (this.hits.size > 5000) for (const k of [...this.hits.keys()]) this.live(k);
    const e = this.live(key) ?? { count: 0, until: Date.now() + this.windowMs };
    e.count++;
    this.hits.set(key, e);
  }
  /** Contrôle et compte, pour limiter un débit et non des échecs. */
  hit(key: string) {
    this.check(key);
    this.add(key);
  }
  /** Annule un essai compté d'avance. */
  undo(key: string) {
    const e = this.live(key);
    if (e) e.count--;
  }
  reset(key: string) {
    this.hits.delete(key);
  }
}

export const MINUTE = 60_000;
