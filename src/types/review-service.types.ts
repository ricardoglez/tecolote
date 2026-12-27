import type {
  PackVersion,
  ReviewPack,
  ReviewPackBuilder,
  ReviewPackClient,
  ReviewPackV2,
} from './review.types.js';

/**
 * Consulta de construcción de pack compartida por la tool MCP `get_review_pack`
 * y el CLI `tecolote-review-pack`. Lo que depende del entorno (`token`, `source`,
 * `baseUrl`) llega explícito desde el composition root, nunca se lee aquí.
 */
export interface BuildPackQuery {
  owner: string;
  repo: string;
  number: number;
  headSha?: string;
  runChecks?: boolean;
  packVersion?: PackVersion;
  /** Token para clonar el head; el composition root lo resuelve. */
  token?: string;
  /** Fuente del repositorio (ruta local o URL); si falta se deriva de la URL base. */
  source?: string;
  /** URL base del API cuando el port no la expone. */
  baseUrl?: string;
  /** Entorno para resolver `openspec`; lo inyecta el composition root. */
  env?: NodeJS.ProcessEnv;
}

/** Dependencias de `buildPack`: el port del cliente y el builder inyectable. */
export interface BuildPackDeps {
  client: ReviewPackClient;
  builder?: ReviewPackBuilder;
}

/** Pack que devuelve el servicio (v1 con `pack_hash` o v2 con hashes). */
export type PackBuildResult = ReviewPack | ReviewPackV2;
