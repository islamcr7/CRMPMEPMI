import 'dotenv/config';

export const config = {
  // API_PORT (et non PORT) pour éviter les conflits avec les outils qui définissent PORT pour le frontend
  // En hébergement (Render…), la plateforme impose PORT ; API_PORT reste prioritaire en local.
  port: Number(process.env.API_PORT ?? process.env.PORT ?? 4000),
  jwtSecret: process.env.JWT_SECRET ?? '',
  isProd: process.env.NODE_ENV === 'production',
  tokenTtlDays: 7,
  /** Adresse publique du CRM, pour les liens envoyés par email. Jamais déduite de la requête (en-tête Host falsifiable). */
  appUrl: (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.API_PORT ?? process.env.PORT ?? 4000}`).replace(/\/+$/, ''),
  /** Nombre de proxys de confiance devant l'API ; 0 = connexion directe, l'en-tête X-Forwarded-For est ignoré */
  trustProxy: Number(process.env.TRUST_PROXY ?? (process.env.RENDER ? 1 : 0)),
  /** Assistant IA : fournisseur compatible « OpenAI » (chat/completions avec outils) */
  ai: {
    apiKey: process.env.AI_API_KEY ?? '',
    baseUrl: (process.env.AI_BASE_URL ?? '').replace(/\/+$/, ''),
    model: process.env.AI_MODEL ?? '',
    /** Nombre maximal d'allers-retours modèle ↔ outils par message */
    maxSteps: Number(process.env.AI_MAX_STEPS ?? 8),
    timeoutMs: Number(process.env.AI_TIMEOUT_MS ?? 60_000),
  },
  /** Envoi d’emails (devis, factures, relances) par un serveur SMTP */
  smtp: {
    host: process.env.SMTP_HOST ?? '',
    port: Number(process.env.SMTP_PORT || 587),
    user: process.env.SMTP_USER ?? '',
    pass: process.env.SMTP_PASS ?? '',
    /** Adresse d’expédition ; par défaut, l’identifiant SMTP */
    from: process.env.SMTP_FROM || process.env.SMTP_USER || '',
  },
};

/** L'adresse publique est-elle utilisable par un client ? (pas localhost) */
export const publicUrlConfigured = () => !!(process.env.APP_URL || process.env.RENDER_EXTERNAL_URL);
export const mailConfigured = () => !!(config.smtp.host && config.smtp.from);
export const aiConfigured = () => !!(config.ai.baseUrl && config.ai.model);

if (!config.jwtSecret || config.jwtSecret.length < 16) {
  throw new Error('JWT_SECRET manquant ou trop court dans server/.env');
}
