import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ValidationError } from '../errors.js';
import {
  PublicationEntryState,
  type DurablePublicationStoreOptions,
  type PublicationEntry,
  type PublicationStore,
} from '../types/review.types.js';

/**
 * Tienda en memoria de publicaciones validadas (D5): un `Map` por proceso,
 * inyectable en el pipeline. El mismo proceso no publica dos veces la misma
 * clave y reconcilia tras un fallo ambiguo; el estado no sobrevive reinicios.
 */
export function createPublicationStore(): PublicationStore {
  const entries = new Map<string, PublicationEntry>();

  return {
    get(key: string): PublicationEntry | undefined {
      const entry = entries.get(key);
      return entry ? { ...entry } : undefined;
    },

    begin(key: string): void {
      entries.set(key, { state: PublicationEntryState.Submitting });
    },

    complete(key: string, result: { review_id: number; state?: string }): void {
      entries.set(key, {
        state: PublicationEntryState.Submitted,
        review_id: result.review_id,
        ...(result.state !== undefined ? { gitea_state: result.state } : {}),
      });
    },

    markUnknown(key: string, reason: string): void {
      entries.set(key, { state: PublicationEntryState.Unknown, reason });
    },

    markReady(key: string): void {
      entries.set(key, { state: PublicationEntryState.Ready });
    },
  };
}

/** Versión del formato del archivo de tienda durable. */
const STORE_FILE_VERSION = 1;
/** Motivo con el que una entrada `submitting` recuperada del disco se vuelve `unknown`. */
export const RECOVERED_IN_FLIGHT_REASON =
  'recovered in-flight publication after restart: the previous process stopped between begin and complete';

const VALID_STATES = new Set<string>(Object.values(PublicationEntryState));

/** Valida una entrada cargada del archivo; lanza si la forma no es la esperada. */
function parseEntry(filePath: string, key: string, raw: unknown): PublicationEntry {
  const fail = (detail: string): never => {
    throw new ValidationError(
      `Publication store file ${filePath} has an invalid entry for key "${key}": ${detail}`,
    );
  };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return fail('entry must be an object');
  }
  const record = raw as Record<string, unknown>;
  const state = record.state;
  if (typeof state !== 'string' || !VALID_STATES.has(state)) {
    return fail(`unknown state ${JSON.stringify(state)}`);
  }
  if (record.review_id !== undefined && typeof record.review_id !== 'number') {
    return fail('review_id must be a number');
  }
  if (record.gitea_state !== undefined && typeof record.gitea_state !== 'string') {
    return fail('gitea_state must be a string');
  }
  if (record.reason !== undefined && typeof record.reason !== 'string') {
    return fail('reason must be a string');
  }
  return {
    state: state as PublicationEntryState,
    ...(record.review_id !== undefined ? { review_id: record.review_id as number } : {}),
    ...(record.gitea_state !== undefined ? { gitea_state: record.gitea_state as string } : {}),
    ...(record.reason !== undefined ? { reason: record.reason as string } : {}),
  };
}

/**
 * Carga el archivo de la tienda durable (D1–D3). No existe ⇒ mapa vacío sin
 * escribir nada. Corrupto, forma inesperada o `version` desconocida ⇒
 * `ValidationError` (fail-closed: nunca se publica a ciegas ni se pisa el
 * archivo). Una entrada `submitting` recuperada del disco pudo o no haberse
 * publicado ⇒ se lee como `unknown` con motivo de recuperación y se persiste.
 */
function loadStoreFile(filePath: string): Map<string, PublicationEntry> {
  const entries = new Map<string, PublicationEntry>();
  if (!existsSync(filePath)) {
    return entries;
  }
  let parsed: unknown;
  const text = readFileSync(filePath, 'utf8');
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new ValidationError(
      `Publication store file ${filePath} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError(`Publication store file ${filePath} has an unexpected shape: expected an object`);
  }
  const record = parsed as Record<string, unknown>;
  if (record.version !== STORE_FILE_VERSION) {
    throw new ValidationError(
      `Publication store file ${filePath} has unsupported version ${JSON.stringify(record.version)} (expected ${STORE_FILE_VERSION})`,
    );
  }
  const rawEntries = record.entries;
  if (typeof rawEntries !== 'object' || rawEntries === null || Array.isArray(rawEntries)) {
    throw new ValidationError(
      `Publication store file ${filePath} has an unexpected shape: "entries" must be an object`,
    );
  }
  for (const [key, raw] of Object.entries(rawEntries as Record<string, unknown>)) {
    entries.set(key, parseEntry(filePath, key, raw));
  }
  return entries;
}

/**
 * Escritura atómica: temporal en el mismo directorio + `rename`. Si escribir o
 * renombrar falla, el temporal se borra antes de propagar el error (nunca deja
 * huérfanos `.tmp-*`) y el archivo previo queda intacto.
 */
function persistStoreFile(filePath: string, entries: Map<string, PublicationEntry>): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const payload = `${JSON.stringify(
    { version: STORE_FILE_VERSION, entries: Object.fromEntries(entries) },
    null,
    2,
  )}\n`;
  try {
    writeFileSync(tmpPath, payload, 'utf8');
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // La limpieza del temporal no oculta el error original.
    }
    throw error;
  }
}

/**
 * Tienda durable de publicaciones (F6 T6.1, D1–D3): mismo contrato
 * `PublicationStore` que la de memoria, con un archivo JSON por instalación.
 * Cada mutación persiste el mapa completo de forma atómica (temporal +
 * `rename`); el estado se carga al crear. Una entrada `submitting` del archivo
 * se convierte en `unknown` (recuperación tras caída) para que el pipeline la
 * reconcilie por marcador antes de cualquier POST. Actívala con
 * `TECOLOTE_PUBLICATION_STORE=<ruta>` en el composition root.
 */
export function createDurablePublicationStore(
  options: DurablePublicationStoreOptions,
): PublicationStore {
  const { filePath } = options;
  const entries = loadStoreFile(filePath);
  /** Claves con POST en vuelo en ESTE proceso (no se recuperan al releer el disco). */
  const localInFlight = new Set<string>();

  /**
   * Convierte `submitting` ajenos (proceso anterior o otro proceso que murió)
   * en `unknown` con motivo de recuperación; muta el mapa y devuelve si cambió
   * algo. Los `submitting` propios (`localInFlight`) se dejan intactos: son
   * POST en vuelo de este proceso.
   */
  function recoverForeignSubmitting(target: Map<string, PublicationEntry>): boolean {
    let changed = false;
    for (const [key, entry] of target) {
      if (entry.state === PublicationEntryState.Submitting && !localInFlight.has(key)) {
        target.set(key, { state: PublicationEntryState.Unknown, reason: RECOVERED_IN_FLIGHT_REASON });
        changed = true;
      }
    }
    return changed;
  }

  if (recoverForeignSubmitting(entries)) {
    persistStoreFile(filePath, entries);
  }

  /**
   * Fusiona lo que hay en disco con el mapa en memoria (F6 review 371 F-1):
   * dos procesos que comparten el mismo archivo (p. ej. dos sesiones stdio)
   * no se pisan; la escritura persiste la unión y cada lectura ve lo que la
   * otra instancia persistió. Un archivo corrupto sigue fallando cerrado. Un
   * `submitting` leído del disco que no es de este proceso se recupera a
   * `unknown` (review 373 F-1) para que el pipeline lo reconcilie por marcador
   * en vez de quedarse atascado.
   */
  const syncFromDisk = (): void => {
    if (!existsSync(filePath)) {
      return;
    }
    const disk = loadStoreFile(filePath);
    for (const [key, entry] of disk) {
      entries.set(key, entry);
    }
    if (recoverForeignSubmitting(entries)) {
      persistStoreFile(filePath, entries);
    }
  };

  const put = (key: string, entry: PublicationEntry): void => {
    syncFromDisk();
    entries.set(key, entry);
    persistStoreFile(filePath, entries);
  };

  return {
    get(key: string): PublicationEntry | undefined {
      syncFromDisk();
      const entry = entries.get(key);
      return entry ? { ...entry } : undefined;
    },

    begin(key: string): void {
      localInFlight.add(key);
      put(key, { state: PublicationEntryState.Submitting });
    },

    complete(key: string, result: { review_id: number; state?: string }): void {
      // `localInFlight` se borra después de `put`: mientras `put` relee el
      // disco, la entrada propia con `submitting` no debe recuperarse a
      // `unknown` (una sola escritura, sin estado transitorio; review 374).
      put(key, {
        state: PublicationEntryState.Submitted,
        review_id: result.review_id,
        ...(result.state !== undefined ? { gitea_state: result.state } : {}),
      });
      localInFlight.delete(key);
    },

    markUnknown(key: string, reason: string): void {
      put(key, { state: PublicationEntryState.Unknown, reason });
      localInFlight.delete(key);
    },

    markReady(key: string): void {
      put(key, { state: PublicationEntryState.Ready });
      localInFlight.delete(key);
    },
  };
}
