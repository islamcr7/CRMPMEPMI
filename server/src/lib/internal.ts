import { randomBytes } from 'node:crypto';
import type { Request } from 'express';

/** Jeton propre à ce processus : identifie les appels que l'assistant IA fait à l'API du CRM. */
export const AI_CALL_TOKEN = randomBytes(24).toString('hex');
export const AI_CALL_HEADER = 'x-crm-assistant';
export const isAiCall = (req: Request) => req.headers[AI_CALL_HEADER] === AI_CALL_TOKEN;
